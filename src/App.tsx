import { lazy, Suspense, useEffect, useRef } from 'react';
import { Shell } from './shell/Shell';
import { BlackScreen, BootScreen, LockScreen } from './shell/Screens';
import { ScreenFilter } from './shell/Hosts';
import { ShellIntro } from './shell/ShellIntro';
import { useApplyTheme } from './shell/theme';
import { startNativeIntegration } from './system/integration';
import { isShellMode } from './system/native';
import { useSystem } from './system/store';

// Shell mode (Windows desktop app, opted in): every surface is its own window.
const ShellHost = lazy(() => import('./shell/native/host').then((m) => ({ default: m.ShellHost })));

export function App() {
  if (isShellMode) {
    return (
      <Suspense fallback={null}>
        <ShellHost />
      </Suspense>
    );
  }
  return <ClassicApp />;
}

function ClassicApp() {
  useApplyTheme();
  const phase = useSystem((s) => s.phase);
  const loggedIn = useRef(false);
  if (phase === 'desktop') loggedIn.current = true;
  if (phase === 'boot' || phase === 'off') loggedIn.current = false;

  useEffect(() => startNativeIntegration(), []);

  // The desktop stays mounted under the lock screen so windows survive locking.
  const showShell = loggedIn.current || phase === 'desktop';
  return (
    <>
      {showShell && <Shell />}
      {phase === 'boot' && <BootScreen />}
      {phase === 'locked' && <LockScreen firstLogin={!loggedIn.current} />}
      {(phase === 'sleep' || phase === 'off' || phase === 'restart') && <BlackScreen kind={phase} />}
      <ShellIntro />
      <ScreenFilter />
    </>
  );
}
