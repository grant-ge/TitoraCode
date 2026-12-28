import { NextCli } from '../../../components/CliSource'
import { useI18n } from '../../../i18n'
import { useTerminalStore } from '../../../stores/terminal'
import type { Engine } from '../../../../shared/terminal'

export function EmptyState({ create }: { create: (engine: Engine) => void }) {
  const { t } = useI18n()
  const cwd = useTerminalStore(s => s.tabs.find(tab => tab.id === s.activeTabId)?.cwd)
  return <div className="chat-empty">
    <h3>{t('chat.create')}</h3>
    <p title={cwd}>{cwd?.split(/[\\/]/).pop() || t('welcome.openProject')}</p>
    <button className="settings-action" onClick={() => create('claude')}>{t('chat.newClaude')}<NextCli engine="claude" /></button>
    <button className="settings-action" onClick={() => create('codex')}>{t('chat.newCodex')}<NextCli engine="codex" /></button>
  </div>
}
