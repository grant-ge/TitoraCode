import { createHighlighterCore } from 'shiki/core'
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript'
import { bundledLanguages } from 'shiki/langs'
import githubDark from '@shikijs/themes/github-dark'
import githubLight from '@shikijs/themes/github-light'

self.onmessage = async ({ data }) => {
  try {
    const grammar = bundledLanguages[data.lang as keyof typeof bundledLanguages]
    if (!grammar) return self.postMessage('')
    const highlighter = await createHighlighterCore({
      langs: [grammar], themes: [githubDark, githubLight], engine: createJavaScriptRegexEngine(),
    })
    self.postMessage(highlighter.codeToHtml(data.content, { lang: data.lang, theme: data.theme }))
    highlighter.dispose()
  } catch {
    self.postMessage('')
  }
}
