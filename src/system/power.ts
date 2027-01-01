import { isShellMode, native } from './native';
import { useSettings } from './settings';
import { sys, useSystem } from './store';

function closeAll() {
  const s = sys();
  Object.keys(s.windows).forEach((id) => s.close(id));
}

/**
 * Shell mode: YourMac is the Windows desktop, so these are the real thing
 * (Windows' lock screen, sleep, restart), not screens drawn by YourMac.
 */
function system(action: 'lock' | 'sleep' | 'restart' | 'shutdown' | 'logout'): boolean {
  if (!isShellMode || !native?.desktop) return false;
  void native.desktop.power(action).catch((err: Error) =>
    useSystem.getState().notify({ appId: 'settings', title: 'Windows didn’t allow that', body: err.message }),
  );
  return true;
}

export const power = {
  lock() {
    if (system('lock')) return;
    sys().setPhase('locked');
  },
  sleep() {
    if (system('sleep')) return;
    sys().setPhase('sleep');
  },
  logOut() {
    if (system('logout')) return;
    closeAll();
    setTimeout(() => sys().setPhase('locked'), 300);
  },
  restart() {
    if (system('restart')) return;
    closeAll();
    setTimeout(() => sys().setPhase('restart'), 300);
    setTimeout(() => sys().setPhase('boot'), 1800);
  },
  shutDown() {
    if (system('shutdown')) return;
    closeAll();
    setTimeout(() => {
      if (native) void native.window.quit();
      else sys().setPhase('off');
    }, 500);
  },
  confirm(kind: 'restart' | 'shutdown' | 'logout') {
    const name = useSettings.getState().userName;
    const text = {
      restart: ['Are you sure you want to restart your computer now?', 'Restart'],
      shutdown: [
        native && !isShellMode ? 'Are you sure you want to quit YourMac and return to Windows?' : 'Are you sure you want to shut down your computer now?',
        'Shut Down',
      ],
      logout: [`Are you sure you want to quit all applications and log out ${name}?`, 'Log Out'],
    }[kind];
    useSystem.getState().showAlert({
      title: text[0],
      message: isShellMode ? 'Unsaved work in other apps may be lost.' : 'Open windows will close.',
      buttons: [
        { label: 'Cancel' },
        {
          label: text[1],
          primary: true,
          action: () => (kind === 'restart' ? power.restart() : kind === 'shutdown' ? power.shutDown() : power.logOut()),
        },
      ],
    });
  },
};
