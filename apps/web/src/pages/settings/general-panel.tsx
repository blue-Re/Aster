import { useEffect, useState } from 'react';
import { Icon } from '../../components/icons';
import { Select } from '../../components/select';
import { localeFor, useI18n, type Lang, type TranslationKey } from '../../lib/i18n';
import { getThemePref, setThemePref, type ThemePref } from '../../lib/theme';
import { useAppData } from '../../state/app';
import type { DiagnosticsSnapshot, UpdateState } from '../../types';

const FEEDBACK_URL = 'https://github.com/glass-harness/glass-harness/issues';

const UPDATE_STATUS_KEYS: Record<UpdateState['status'], TranslationKey> = {
  idle: 'general.updateStatus.idle',
  checking: 'general.updateStatus.checking',
  available: 'general.updateStatus.available',
  'up-to-date': 'general.updateStatus.up-to-date',
  downloading: 'general.updateStatus.downloading',
  downloaded: 'general.updateStatus.downloaded',
  error: 'general.updateStatus.error',
  unsupported: 'general.updateStatus.unsupported',
};

function formatTime(iso: string | null | undefined, locale: string): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString(locale, { hour12: false });
}

export function GeneralPanel() {
  const { t, lang, setLang } = useI18n();
  const { health } = useAppData();
  const runtime = window.desktopRuntime;
  const [theme, setTheme] = useState<ThemePref>(() => getThemePref());
  const [update, setUpdate] = useState<UpdateState | null>(null);
  const [busy, setBusy] = useState('');
  const [updateError, setUpdateError] = useState('');
  const [diagnostics, setDiagnostics] = useState<DiagnosticsSnapshot | null>(null);
  const [telemetry, setTelemetry] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!runtime?.updater) return;
    let disposed = false;
    runtime.updater
      .getState()
      .then((state) => {
        if (!disposed) setUpdate(state);
      })
      .catch(() => undefined);
    const unsubscribe = runtime.updater.onStatus((state) => setUpdate(state));
    return () => {
      disposed = true;
      unsubscribe();
    };
  }, [runtime]);

  useEffect(() => {
    if (!runtime?.diagnostics) return;
    runtime.diagnostics
      .get()
      .then((snapshot) => {
        setDiagnostics(snapshot);
        setTelemetry(snapshot.telemetryOptIn);
      })
      .catch(() => undefined);
  }, [runtime]);

  const changeTheme = (value: string) => {
    const next: ThemePref = value === 'light' || value === 'dark' ? value : 'system';
    setThemePref(next);
    setTheme(next);
  };

  const changeLang = (value: string) => {
    setLang(value === 'en' ? 'en' : 'zh');
  };

  const checkUpdate = async () => {
    if (!runtime?.updater) return;
    setBusy('check');
    setUpdateError('');
    try {
      setUpdate(await runtime.updater.check());
    } catch (reason: any) {
      setUpdateError(reason?.message ?? t('general.checkUpdateFailed'));
    } finally {
      setBusy('');
    }
  };

  const downloadUpdate = async () => {
    if (!runtime?.updater) return;
    setBusy('download');
    setUpdateError('');
    try {
      setUpdate(await runtime.updater.download());
    } catch (reason: any) {
      setUpdateError(reason?.message ?? t('general.downloadUpdateFailed'));
    } finally {
      setBusy('');
    }
  };

  const installUpdate = async () => {
    if (!runtime?.updater) return;
    setBusy('install');
    setUpdateError('');
    try {
      const result = await runtime.updater.install();
      if (!result.ok) setUpdateError(result.error ?? t('general.installUpdateFailed'));
    } catch (reason: any) {
      setUpdateError(reason?.message ?? t('general.installUpdateFailed'));
    } finally {
      setBusy('');
    }
  };

  const toggleTelemetry = async (next: boolean) => {
    if (!runtime?.diagnostics) return;
    try {
      const saved = await runtime.diagnostics.setTelemetry(next);
      setTelemetry(saved.optIn);
    } catch {
      // 忽略
    }
  };

  const diagnosticsText = diagnostics
    ? [
        t('general.versionLine', {
          app: diagnostics.appVersion,
          electron: diagnostics.electron,
          chrome: diagnostics.chrome,
          node: diagnostics.node,
        }),
        t('general.diag.platform', { value: `${diagnostics.platform}/${diagnostics.arch}` }),
        t('general.diag.packaged', { value: String(diagnostics.packaged) }),
        t('general.diag.runtime', {
          startup: diagnostics.startupMs ?? '—',
          memory: diagnostics.memoryMB,
          uptime: diagnostics.uptimeSeconds,
        }),
        t('general.diag.gateway', { status: health?.status ?? 'unknown', file: health?.storage?.file ?? '—' }),
        t('general.diag.userData', { path: diagnostics.userDataDir }),
        t('general.diag.logs', { path: diagnostics.logsDir }),
      ].join('\n')
    : t('general.diag.browser', { version: health?.version ?? '—', userAgent: navigator.userAgent });

  const copyDiagnostics = async () => {
    try {
      await navigator.clipboard.writeText(diagnosticsText);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // 剪贴板不可用时忽略
    }
  };

  const openFeedback = () => {
    if (runtime?.openExternal) {
      void runtime.openExternal(FEEDBACK_URL);
    } else {
      window.open(FEEDBACK_URL, '_blank', 'noopener,noreferrer');
    }
  };

  const statusMessage = updateError || update?.message || '';
  const showDownload = update?.status === 'available';
  const showInstall = update?.status === 'downloaded';
  const checking = busy === 'check' || update?.status === 'checking';
  const downloading = busy === 'download' || update?.status === 'downloading';

  return (
    <div className="stack">
      <section className="panel-card">
        <div className="panel-head">
          <h2 className="panel-title">{t('general.appearance')}</h2>
        </div>
        <div className="form-grid">
          <label className="field">
            <span>{t('general.appearance')}</span>
            <Select
              value={theme}
              options={[
                { value: 'system', label: t('general.theme.system') },
                { value: 'dark', label: t('general.theme.dark') },
                { value: 'light', label: t('general.theme.light') },
              ]}
              onChange={changeTheme}
              variant="field"
              ariaLabel={t('general.appearance')}
            />
            <small className="field-hint">{t('general.appearanceHint')}</small>
          </label>
          <label className="field">
            <span>{t('general.language')}</span>
            <Select
              value={lang}
              options={[
                { value: 'zh', label: t('general.lang.zh') },
                { value: 'en', label: t('general.lang.en') },
              ]}
              onChange={changeLang}
              variant="field"
              ariaLabel={t('general.language')}
            />
            <small className="field-hint">{t('general.languageHint')}</small>
          </label>
        </div>
      </section>

      <section className="panel-card">
        <div className="panel-head">
          <h2 className="panel-title">{t('general.updates')}</h2>
          <span className="panel-sub">
            {t('general.currentVersion')} v{update?.currentVersion ?? health?.version ?? '—'}
            {runtime?.version ? ` · Electron ${runtime.version}` : ''}
          </span>
        </div>
        <p className="panel-sub panel-sub-block">{t('general.updatesHint')}</p>
        {runtime?.updater ? (
          <div className="update-box">
            <div className="update-row">
              <span className={`status-pill ${update?.status === 'error' ? 'error' : update?.status === 'downloaded' || update?.status === 'up-to-date' ? 'connected' : 'unknown'}`}>
                {t(UPDATE_STATUS_KEYS[update?.status ?? 'idle'])}
              </span>
              <span className="update-message">{statusMessage || (update?.status === 'idle' ? '—' : '')}</span>
              <div className="row-actions">
                <button className="btn btn-primary btn-sm" onClick={() => void checkUpdate()} disabled={checking || downloading}>
                  {checking ? '…' : t('general.checkUpdate')}
                </button>
                {showDownload && (
                  <button className="btn btn-primary btn-sm" onClick={() => void downloadUpdate()} disabled={downloading}>
                    {downloading ? `${update?.progress ?? 0}%` : t('general.downloadUpdate')}
                  </button>
                )}
                {showInstall && (
                  <button className="btn btn-primary btn-sm" onClick={() => void installUpdate()} disabled={busy === 'install'}>
                    {t('general.installUpdate')}
                  </button>
                )}
              </div>
            </div>
            {update?.status === 'downloading' && (
              <div className="update-progress">
                <span style={{ width: `${update.progress ?? 0}%` }} />
              </div>
            )}
            {update?.releaseNotes && (
              <details className="sub-details" open={update.status === 'available'}>
                <summary>{t('general.releaseNotes')}</summary>
                <pre className="template-preview">{update.releaseNotes}</pre>
              </details>
            )}
            {update?.updatedAt && <div className="row-sub">{t('general.lastChecked', { time: formatTime(update.updatedAt, localeFor(lang)) })}</div>}
          </div>
        ) : (
          <div className="empty-state compact">{t('general.webUpdateNote')}</div>
        )}
      </section>

      <section className="panel-card">
        <details className="advanced-panel settings-support-details">
          <summary>{t('general.diagnosticsSupport')}</summary>
          <p className="panel-sub panel-sub-block">{t('general.diagnosticsHint')}</p>
          <div className="form-actions">
            <button className="btn btn-ghost btn-sm" onClick={() => void copyDiagnostics()}>
              <Icon name={copied ? 'check' : 'copy'} size={13} /> {copied ? t('general.copied') : t('general.copyDiagnostics')}
            </button>
            <button className="btn btn-ghost btn-sm" onClick={openFeedback}>
              {t('general.feedback')}
            </button>
          </div>
          <div className="kv-list">
            {diagnostics && diagnostics.startupMs !== null && (
              <div className="kv-row">
                <span className="kv-key">{t('general.startupTime')}</span>
                <span className="kv-value mono">
                  {diagnostics.startupMs} {t('general.ms')}
                </span>
              </div>
            )}
            <div className="kv-row">
              <span className="kv-key">{t('general.telemetry')}</span>
              <span className="kv-value">
                {runtime?.diagnostics ? (
                  <label className="checkbox-row">
                    <input type="checkbox" checked={telemetry} onChange={(event) => void toggleTelemetry(event.target.checked)} />
                    <span>{t('general.telemetry')}</span>
                  </label>
                ) : (
                  <span className="muted-text">{t('general.telemetryUnavailable')}</span>
                )}
              </span>
            </div>
          </div>
          <div className="form-actions">
            {runtime?.diagnostics && diagnostics && (
              <button className="btn btn-ghost btn-sm" onClick={() => void runtime.openPath?.(diagnostics.logsDir)}>
                {t('general.openLogs')}
              </button>
            )}
          </div>
        </details>
      </section>
    </div>
  );
}

export type { Lang };
