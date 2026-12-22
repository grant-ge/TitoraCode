import { useState, useRef } from 'react'
import { useNetworkStore } from '../../stores/network'
import { useI18n } from '../../i18n'
import { NetworkPopover } from './NetworkPopover'

/**
 * Color-coded dot + latency text for the StatusBar. Click opens the
 * NetworkPopover with detail + actions (test / reconnect).
 */
export function NetworkIndicator({ onSettings }: { onSettings: () => void }) {
  const { t } = useI18n()
  const environment = useNetworkStore(s => s.environment)
  const { actualIp, latencyMs } = environment.appProxy ?? {}
  const lastError = environment.error
  const testing = useNetworkStore(s => s.testing)
  const [popoverOpen, setPopoverOpen] = useState(false)
  const anchorRef = useRef<HTMLButtonElement>(null)

  // Choose color + text based on state.
  // Precedence: testing > error > no data > latency buckets
  let dotColor: string
  let text: string
  const tunnel = environment.appProxy?.tunnel
  const { choice, regional } = environment
  const routeLabel = choice?.nodes || choice?.relay || ('id' in regional ? regional.id.toUpperCase() : '')
  if (environment.phase !== 'on') {
    dotColor = environment.phase === 'error' ? 'var(--error)' : 'var(--text-muted)'
    text = environment.stage ? t(`network.stage.${environment.stage}`) : t(`network.phase.${environment.phase}`)
  } else if (testing) {
    dotColor = 'var(--text-muted)'
    text = t('network.testing')
  } else if (lastError) {
    dotColor = 'var(--error, #ef4444)'
    text = t('network.error')
  } else if (!actualIp) {
    dotColor = 'var(--warning-text, #f59e0b)'
    text = t('network.unverified')
  } else if (latencyMs == null) {
    dotColor = 'var(--text-muted)'
    text = t('network.connected')
  } else if (latencyMs < 300) {
    dotColor = 'var(--success, #22c55e)'
    text = `${latencyMs}ms`
  } else if (latencyMs < 800) {
    dotColor = 'var(--warning-text, #f59e0b)'
    text = `${latencyMs}ms`
  } else {
    dotColor = 'var(--error, #ef4444)'
    text = `${latencyMs}ms`
  }

  if (tunnel?.phase === 'error') dotColor = 'var(--warning)'

  return (
    <>
      <button aria-expanded={popoverOpen}
        ref={anchorRef}
        data-testid="network-indicator"
        onClick={() => setPopoverOpen((v) => !v)}
        title={routeLabel || t('network.indicatorTooltip')}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 5,
          cursor: 'pointer',
          userSelect: 'none',
          height: '100%',
          padding: '0 2px',
          // Reserve enough width for "Reconnecting..." so the StatusBar
          // layout does not jitter as the latency text length changes.
          minWidth: 72,
        }}
      >
        <span
          style={{
            width: 6,
            height: 6,
            borderRadius: '50%',
            background: dotColor,
            flexShrink: 0,
            transition: 'background 0.3s',
            animation: (testing) ? 'pulse 1s infinite' : undefined,
          }}
        />
        <span style={{ fontSize: 12, color: 'var(--text-secondary)', whiteSpace: 'nowrap', maxWidth: 'min(245px, 32vw)', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {tunnel && ['on', 'error'].includes(tunnel.phase) && (tunnel.system ? t('policy.system') : 'TUN') + (tunnel.phase === 'error' ? ' ! · ' : ' · ')}
          {environment.appProxy?.access?.lan && 'LAN · '}
          {environment.phase === 'on' && environment.appProxy?.mode && t(environment.appProxy.mode === 'rules' ? 'policy.rules' : 'policy.global') + ' · '}
          {environment.phase === 'on' && routeLabel ? `${routeLabel} · ${text}` : text}
        </span>
      </button>
      {popoverOpen && (
        <NetworkPopover
          anchorEl={anchorRef.current}
          onSettings={() => { setPopoverOpen(false); onSettings() }}
          onClose={() => setPopoverOpen(false)}
        />
      )}
    </>
  )
}
