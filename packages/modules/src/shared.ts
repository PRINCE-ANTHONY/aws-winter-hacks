export const LOCAL_ESTIMATE_LABEL = 'Local estimate (browser engine)';
export const MIN_TOUCH_TARGET_PX = 44;

export interface AccessibilityMeta {
  role: 'region' | 'status' | 'group';
  ariaLabel: string;
  ariaLive?: 'polite' | 'assertive' | 'off';
  mobileTouchTargetPx: number;
  keyboardHint?: string;
}

export interface ModuleMetric {
  label: string;
  value: string;
  note?: string;
}

export interface ModuleViewDescriptor<TState = unknown> {
  id: 'fogbudget' | 'sunside' | 'dhoopshift' | 'fogmode';
  title: string;
  estimateLabel: string;
  accessibility: AccessibilityMeta;
  metrics: ModuleMetric[];
  warnings: string[];
  state: TState;
  /** Escaped, CSP-safe semantic HTML fallback (no inline scripts, all text escaped). */
  html: string;
}

/** Escape untrusted text before placing into any HTML string (spec §11.1 safe text rendering). */
export function escapeText(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatPercentRounded5(p: number): string {
  const clamped = Math.max(0, Math.min(1, p));
  return `${Math.round((clamped * 100) / 5) * 5}%`;
}

export function formatClockTime(epochMs: number, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).format(new Date(epochMs));
  } catch {
    return new Date(epochMs).toISOString().slice(11, 16);
  }
}

export function formatEffectiveSunHours(microHours: number): string {
  return `${(microHours / 1_000_000).toFixed(2)} eff. sun h`;
}

export function renderSafeSectionHtml(
  title: string,
  estimateLabel: string,
  ariaLabel: string,
  metrics: readonly ModuleMetric[],
  warnings: readonly string[],
  options?: { role?: AccessibilityMeta['role']; ariaLive?: AccessibilityMeta['ariaLive']; keyboardHint?: string },
): string {
  const role = options?.role ?? 'region';
  const ariaLiveAttr = options?.ariaLive ? ` aria-live="${escapeText(options.ariaLive)}"` : '';
  const keyboardAttr = options?.keyboardHint ? ` data-keyboard-hint="${escapeText(options.keyboardHint)}"` : '';
  const metricItems = metrics
    .map(
      (m) =>
        `<li><strong>${escapeText(m.label)}:</strong> <span>${escapeText(m.value)}</span>${
          m.note ? ` <small>${escapeText(m.note)}</small>` : ''
        }</li>`,
    )
    .join('');
  const warningItems = warnings
    .map((w) => `<p role="note">${escapeText(w)}</p>`)
    .join('');
  return `<section role="${escapeText(role)}"${ariaLiveAttr} aria-label="${escapeText(ariaLabel)}" data-min-target-px="${MIN_TOUCH_TARGET_PX}" data-mobile-layout="stack"${keyboardAttr}><h2>${escapeText(title)}</h2><p>${escapeText(estimateLabel)}</p><ul>${metricItems}</ul>${warningItems}</section>`;
}
