/**
 * System Settings › Appearance › Deep theme (Windhawk). Off by default and
 * never part of the shell-mode consent screen: it installs a third-party
 * program, so it only happens when the person presses "Install and apply"
 * here, and "Remove Deep theme" undoes it. See docs/deep-theme.md.
 */
import { useEffect, useState } from 'react';
import { isShellMode, native } from '../../system/native';
import {
  canApply,
  canRemove,
  modPageUrl,
  progressText,
  RECOMMENDED_MODS,
  resultMessage,
  statusLine,
  WINDHAWK_RELEASE,
  type DeepThemeAction,
} from '../../system/deepTheme';
import { refreshDeepTheme, runDeepTheme, useDeepTheme } from '../../shell/native/deepTheme';
import { Group, Row } from './ui';
import './deep-theme.css';

const open = (url: string) => void native?.shell.openExternal(url).catch(() => undefined);

export function DeepThemeGroup() {
  const status = useDeepTheme((x) => x.status);
  const statusError = useDeepTheme((x) => x.statusError);
  const busy = useDeepTheme((x) => x.busy);
  const progress = useDeepTheme((x) => x.progress);
  const last = useDeepTheme((x) => x.last);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const available = !!native?.desktop && !!native.shellAvailable && native.platform === 'win32';

  useEffect(() => {
    if (available && isShellMode) void refreshDeepTheme();
  }, [available]);

  if (!available) return null;

  const run = (action: DeepThemeAction) => {
    setConfirmRemove(false);
    void runDeepTheme(action).catch(() => undefined);
  };
  const manual = status?.state === 'existing-1.7';
  const message = last ? resultMessage(last.result, last.action) : null;
  const step = busy ? progressText(progress) ?? 'Working…' : null;

  return (
    <Group
      title="Deep theme (Windhawk)"
      footer={
        <>
          Off unless you turn it on. YourMac does not include Windhawk: it is downloaded from its official GitHub release only when you press Install and
          apply. Details: Deep theme in YourMac’s documentation.
        </>
      }
    >
      <div className="dt-body">
        <p>
          Goes further than YourMac can on its own: File Explorer gets a translucent glass window, and notifications get a frosted look and appear at the top
          right. It uses <b>Windhawk</b>, a free, open-source mod engine by Ramen Software that loads small mods into File Explorer and Windows’ notifications.
        </p>

        <h4>What will be installed</h4>
        <ul className="dt-list">
          <li>
            <b>{WINDHAWK_RELEASE.label}</b>, from Windhawk’s official GitHub release. YourMac checks its checksum and digital signature before it runs.
          </li>
          {RECOMMENDED_MODS.map((m) => (
            <li key={m.id}>
              <b>{m.name}</b>: {m.summary}
            </li>
          ))}
        </ul>
        <p className="dt-small">
          The three mods are open source (GPL-3.0). Windhawk downloads them from its own catalogue; YourMac only chooses them and their settings. Installing
          needs <b>one administrator prompt</b>.
        </p>

        <h4>Good to know</h4>
        <ul className="dt-list dt-small">
          <li>It does not restyle Chrome, Edge, Brave, Word, Excel, PowerPoint or VS Code: those apps draw their own windows.</li>
          <li>Windhawk 2.0 is beta software.</li>
          <li>Some antivirus tools warn about programs that load mods into other programs.</li>
          <li>A big Windows update can stop a mod working until its author updates it.</li>
          <li>The first time, Windhawk needs the internet to fetch the mods.</li>
        </ul>

        <h4>How to remove it</h4>
        <p className="dt-small">
          Remove Deep theme (below) puts everything back: YourMac’s mods go, settings of mods you already had come back, and Windhawk is uninstalled if YourMac
          installed it. Uninstalling YourMac offers the same (one administrator prompt). You can also remove Windhawk yourself in Windows Settings › Apps ›
          Installed apps.
        </p>
      </div>

      {!isShellMode ? (
        <Row label="Status" sub="Deep theme can be turned on while YourMac is your desktop (System Settings › Desktop & Dock)." />
      ) : (
        <>
          <Row label="Status" sub={statusError && !status ? `Could not ask the Windows helper: ${statusError}` : statusLine(status)}>
            <button className="btn" disabled={!!busy} onClick={() => void refreshDeepTheme()}>
              Check again
            </button>
          </Row>
          {status?.accountConfigActive && (
            <Row
              label="Your Windows account has its own Windhawk settings"
              sub="One of the recommended mods uses per-account settings in Windhawk. YourMac leaves it alone; switch it back to the shared settings in Windhawk to use Deep theme."
            />
          )}
          {status?.captionButtonsCustomizer && (
            <Row
              label="YourMac’s window buttons are off"
              sub="You turned on Windhawk’s caption-buttons customizer, which draws its own window buttons. YourMac hides its traffic lights so the two don’t overlap; turn that mod off in Windhawk to get them back."
            />
          )}
          {step && (
            <Row label={busy === 'apply' ? 'Installing…' : 'Removing…'} sub={step}>
              <span className="dt-spinner" aria-hidden="true" />
            </Row>
          )}
          {message && !busy && (
            <Row label={message.ok ? 'Done' : 'That did not work'} sub={<span className={message.ok ? undefined : 'dt-error'}>{message.text}</span>} />
          )}
          {!manual && (
            <Row label="Deep theme">
              <button className="btn primary" disabled={!!busy || !canApply(status)} onClick={() => run('apply')}>
                Install and apply
              </button>
              {confirmRemove ? (
                <>
                  <button className="btn destructive" disabled={!!busy} onClick={() => run('uninstall')}>
                    Remove now
                  </button>
                  <button className="btn" onClick={() => setConfirmRemove(false)}>
                    Cancel
                  </button>
                </>
              ) : (
                <button className="btn" disabled={!!busy || !canRemove(status)} onClick={() => setConfirmRemove(true)}>
                  Remove Deep theme
                </button>
              )}
            </Row>
          )}
          {confirmRemove && (
            <Row
              label="Remove Deep theme?"
              sub={
                status?.installedByYourMac
                  ? 'YourMac’s mods are removed and Windhawk is uninstalled, because YourMac installed it. Mods you added to Windhawk yourself go with it. One administrator prompt.'
                  : 'YourMac’s mods are removed and the mods you already had get their settings back. Your Windhawk stays. One administrator prompt.'
              }
            />
          )}
          {manual && (
            <>
              <Row
                label="Manual mode"
                sub="You already have Windhawk 1.7, which YourMac does not change. To get the same look, open each mod’s page and install it in Windhawk:"
              />
              {RECOMMENDED_MODS.map((m) => (
                <Row key={m.id} label={m.name} sub={m.summary}>
                  <button className="btn" onClick={() => open(modPageUrl(m.id))}>
                    Open page
                  </button>
                </Row>
              ))}
            </>
          )}
        </>
      )}
    </Group>
  );
}
