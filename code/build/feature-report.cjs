const { appendFileSync } = require('node:fs')
const targets = require('./desktop-targets.json')
const version = require('../package.json').version

const host = process.platform + '-' + process.arch
const lines = [`### TitoraCode ${version} · build host ${host}`, '']
for (const [name, target] of Object.entries(targets)) {
  lines.push(`- **${name}** · ${target.notes}`)
}
if (!Object.hasOwn(targets, host)) {
  lines.push(`- **${host}** · Unverified platform. No pinned network bundle.`)
}
const report = lines.join('\n') + '\n'
console.log(report)
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, report)
