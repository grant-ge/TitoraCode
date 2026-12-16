use crate::{cli::Engine, now, private_dir};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    borrow::Cow,
    fs::{self, File},
    io::{BufRead, BufReader, BufWriter, Read, Write},
    path::PathBuf,
};
use uuid::Uuid;

const MAX_CHAT: u64 = 4 * 1024 * 1024;

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Meta {
    pub id: Uuid,
    pub engine: Engine,
    pub cwd: PathBuf,
    title: String,
    created_at: u64,
    updated_at: u64,
    message_count: usize,
    claude_session_id: Option<Uuid>,
    codex_thread_id: Option<Uuid>,
}
impl Meta {
    pub fn session(&self) -> Option<Uuid> {
        match self.engine {
            Engine::Codex => self.codex_thread_id,
            Engine::Claude => self.claude_session_id,
        }
    }
}

#[derive(Serialize, Deserialize)]
struct Turn<'a> {
    #[serde(borrow)]
    prompt: Cow<'a, str>,
    #[serde(borrow)]
    answer: Cow<'a, str>,
}

// One atomically replaced snapshot per chat. A short first line lets the
// drawer enumerate titles without decoding transcripts or maintaining an index.
pub struct Store(pub PathBuf);
impl Store {
    fn path(&self, id: Uuid) -> PathBuf {
        self.0.join(format!("{id}.chat"))
    }

    fn open(&self, id: Uuid) -> Result<(Meta, BufReader<File>), String> {
        let path = self.path(id);
        let stat = path.symlink_metadata().map_err(|_| "chat_missing")?;
        if !stat.is_file() || stat.len() > MAX_CHAT {
            return Err("chat_corrupt".into());
        }
        let mut file = BufReader::new(File::open(path).map_err(|_| "chat_missing")?);
        let mut line = String::new();
        (&mut file)
            .take(16384)
            .read_line(&mut line)
            .map_err(|_| "chat_corrupt")?;
        let meta: Meta = serde_json::from_str(&line).map_err(|_| "chat_corrupt")?;
        if meta.id != id || !meta.cwd.is_absolute() || !line.ends_with('\n') {
            return Err("chat_corrupt".into());
        }
        Ok((meta, file))
    }

    // Parse the bounded snapshot once from a contiguous slice. Serde can
    // borrow plain text directly and only allocates for escaped strings.
    fn read<'a>(&self, id: Uuid, body: &'a mut Vec<u8>) -> Result<(Meta, Vec<Turn<'a>>), String> {
        let (meta, file) = self.open(id)?;
        body.clear();
        file.take(MAX_CHAT + 1)
            .read_to_end(body)
            .map_err(|_| "chat_corrupt")?;
        if body.len() as u64 > MAX_CHAT {
            return Err("chat_corrupt".into());
        }
        let turns: Vec<Turn> = serde_json::from_slice(body).map_err(|_| "chat_corrupt")?;
        if meta.message_count != turns.len() * 2 {
            return Err("chat_corrupt".into());
        }
        Ok((meta, turns))
    }

    fn write(&self, meta: &Meta, turns: &[Turn<'_>]) -> Result<(), String> {
        private_dir(&self.0).map_err(|_| "storage_error")?;
        let mut file = tempfile::NamedTempFile::new_in(&self.0).map_err(|_| "storage_error")?;
        let header = serde_json::to_vec(meta).map_err(|_| "storage_error")?;
        if header.len() >= 16384 {
            return Err("invalid_title".into());
        }
        // Stream into a private temporary file. Never replace the old
        // transcript if serialization, flushing, the size check or sync fails.
        {
            let mut writer = BufWriter::new(&mut file);
            writer
                .write_all(&header)
                .and_then(|_| writer.write_all(b"\n"))
                .map_err(|_| "storage_error")?;
            serde_json::to_writer(&mut writer, turns).map_err(|_| "storage_error")?;
            writer.flush().map_err(|_| "storage_error")?;
        }
        if file
            .as_file()
            .metadata()
            .map_err(|_| "storage_error")?
            .len()
            > MAX_CHAT
        {
            return Err("chat_full".into());
        }
        file.as_file().sync_all().map_err(|_| "storage_error")?;
        file.persist(self.path(meta.id))
            .map_err(|_| "storage_error")?;
        Ok(())
    }

    pub fn list(&self) -> Vec<Meta> {
        let mut all = vec![];
        if let Ok(entries) = fs::read_dir(&self.0) {
            for item in entries.flatten() {
                let path = item.path();
                if path.extension().is_none_or(|s| s != "chat") {
                    continue;
                }
                if let Some(id) = path
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .and_then(|s| s.parse::<Uuid>().ok())
                {
                    if let Ok((meta, _)) = self.open(id) {
                        all.push(meta)
                    }
                }
            }
        }
        all.sort_by_key(|m| std::cmp::Reverse(m.updated_at));
        all
    }

    pub fn create(&self, cwd: PathBuf, engine: Engine) -> Result<Meta, String> {
        if !cwd.is_absolute() || !cwd.is_dir() {
            return Err("dir_not_found".into());
        }
        let time = now();
        let meta = Meta {
            id: Uuid::new_v4(),
            engine,
            cwd,
            title: "New chat".into(),
            created_at: time,
            updated_at: time,
            message_count: 0,
            claude_session_id: None,
            codex_thread_id: None,
        };
        self.write(&meta, &[])?;
        Ok(meta)
    }

    pub fn prepare(&self, id: Uuid) -> Result<Meta, String> {
        let (meta, _) = self.read(id, &mut Vec::new())?;
        if !meta.cwd.is_dir() {
            return Err("dir_not_found".into());
        }
        if meta.message_count > 0 && meta.session().is_none() {
            return Err("session_missing".into());
        }
        Ok(meta)
    }

    pub fn commit(
        &self,
        id: Uuid,
        session: Uuid,
        prompt: String,
        answer: String,
    ) -> Result<(), String> {
        let mut body = Vec::new();
        let (mut meta, mut turns) = self.read(id, &mut body)?;
        if meta.session().is_some_and(|expected| expected != session) {
            return Err("session_changed".into());
        }
        if turns.is_empty() && meta.title == "New chat" {
            meta.title = prompt
                .trim()
                .lines()
                .next()
                .unwrap_or("")
                .chars()
                .take(54)
                .collect()
        }
        match meta.engine {
            Engine::Claude => meta.claude_session_id = Some(session),
            Engine::Codex => meta.codex_thread_id = Some(session),
        }
        turns.push(Turn {
            prompt: prompt.into(),
            answer: answer.into(),
        });
        meta.message_count = turns.len() * 2;
        meta.updated_at = now().max(meta.updated_at + 1);
        self.write(&meta, &turns)
    }

    pub fn history(&self, id: Uuid, before: Option<usize>) -> Result<Value, String> {
        let mut body = Vec::new();
        let (_, turns) = self.read(id, &mut body)?;
        let end = before.unwrap_or(turns.len()).min(turns.len());
        let mut start = end;
        let mut bytes = 0;
        while start > 0 && end - start < 50 {
            let row = &turns[start - 1];
            bytes += row.prompt.len() + row.answer.len();
            if start < end && bytes > 256 * 1024 {
                break;
            }
            start -= 1;
        }
        let events: Vec<_> = turns[start..end]
            .iter()
            .flat_map(|t| {
                [
                    json!({"kind":"user_text","text":t.prompt}),
                    json!({"kind":"text","delta":t.answer}),
                ]
            })
            .collect();
        Ok(json!({"events":events,"before":(start>0).then_some(start),"skipped":false}))
    }
    pub fn rename(&self, id: Uuid, title: String) -> Result<(), String> {
        if title.trim().is_empty() || title.len() > 512 {
            return Err("invalid_title".into());
        }
        let mut body = Vec::new();
        let (mut meta, turns) = self.read(id, &mut body)?;
        meta.title = title.trim().to_owned();
        meta.updated_at = now().max(meta.updated_at + 1);
        self.write(&meta, &turns)
    }
    pub fn delete(&self, id: Uuid) -> Result<(), String> {
        fs::remove_file(self.path(id)).map_err(|_| "storage_error".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn pages_long_transcripts_and_preserves_original_on_session_mismatch() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store(dir.path().join("data"));
        let id = store
            .create(dir.path().to_owned(), Engine::Claude)
            .unwrap()
            .id;
        let session = Uuid::new_v4();
        for i in 0..105 {
            store
                .commit(id, session, format!("问题 {i}"), format!("line\n{i}🌱"))
                .unwrap();
        }
        let raw = fs::read(store.path(id)).unwrap();
        assert_eq!(
            store
                .commit(id, Uuid::new_v4(), "bad".into(), "bad".into())
                .unwrap_err(),
            "session_changed"
        );
        assert_eq!(fs::read(store.path(id)).unwrap(), raw);
        let mut body = Vec::new();
        let (_, turns) = store.read(id, &mut body).unwrap();
        assert!(matches!(turns[0].prompt, Cow::Borrowed(_)));
        assert!(matches!(turns[0].answer, Cow::Owned(_)));
        let mut before = None;
        for (first, count) in [(55, 50), (5, 50), (0, 5)] {
            let page = store.history(id, before).unwrap();
            let events = page["events"].as_array().unwrap();
            assert_eq!(events.len(), count * 2);
            for (i, [prompt, answer]) in events.as_chunks::<2>().0.iter().enumerate() {
                assert_eq!(prompt["text"], format!("问题 {}", first + i));
                assert_eq!(answer["delta"], format!("line\n{}🌱", first + i));
            }
            before = page["before"].as_u64().map(|n| n as usize);
            assert_eq!(before, (first > 0).then_some(first));
        }
        store
            .commit(id, session, "multi".into(), "🌱".repeat(65537))
            .unwrap();
        let large = store.history(id, None).unwrap();
        assert_eq!(large["before"], 105);
        assert_eq!(large["events"].as_array().unwrap().len(), 2);
    }

    #[test]
    fn reopen_resume_and_delete_only_app_snapshot() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store(dir.path().join("data"));
        let id = store
            .create(dir.path().to_owned(), Engine::Codex)
            .unwrap()
            .id;
        let session = Uuid::new_v4();
        store
            .commit(id, session, "first".into(), "中文🌱".into())
            .unwrap();
        store.rename(id, "second".into()).unwrap();
        let reopened = Store(store.0.clone());
        assert_eq!(reopened.prepare(id).unwrap().session(), Some(session));
        assert_eq!(reopened.list()[0].title, "second");
        assert_eq!(
            reopened.history(id, None).unwrap()["events"][1]["delta"],
            "中文🌱"
        );
        assert!(reopened
            .commit(id, session, "large".into(), "a".repeat(MAX_CHAT as usize))
            .is_err());
        assert_eq!(reopened.prepare(id).unwrap().message_count, 2);
        fs::write(store.path(Uuid::new_v4()), "bad").unwrap();
        assert_eq!(reopened.list().len(), 1);
        reopened.delete(id).unwrap();
        assert!(dir.path().is_dir());
        assert!(store.commit(id, session, "p".into(), "a".into()).is_err());
    }
}
