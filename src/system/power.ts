import { native } from './native';
import { useSettings } from './settings';
import { sys, useSystem } from './store';

function closeAll() {
  const s = sys();
  Object.keys(s.windows).forEach((id) => s.close(id));
}

export const power = {
  lock() {
    sys().setPhase('locked');
  },
  sleep() {
    sys().setPhase('sleep');
  },
  logOut() {
    closeAll();
    setTimeout(() => sys().setPhase('locked'), 300);
  },
  restart() {
    closeAll();
    setTimeout(() => sys().setPhase('restart'), 300);
    setTimeout(() => sys().setPhase('boot'), 1800);
  },
  shutDown() {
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
        native ? 'Are you sure you want to quit YourMac and return to Windows?' : 'Are you sure you want to shut down your computer now?',
        'Shut Down',
      ],
      logout: [`Are you sure you want to quit all applications and log out ${name}?`, 'Log Out'],
    }[kind];
    useSystem.getState().showAlert({
      title: text[0],
      message: 'Open windows will close.',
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
