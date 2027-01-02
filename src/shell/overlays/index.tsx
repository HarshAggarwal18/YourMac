import { lazy } from 'react';
import { isShellMode } from '../../system/native';
import { useBlurredWallpaper } from '../useWallpaper';
import { AppSwitcher } from './AppSwitcher';
import { ControlCenter } from './ControlCenter';
import { HotCorners } from './HotCorners';
import { Launchpad } from './Launchpad';
import { MissionControl } from './MissionControl';
import { NotificationCenter } from './NotificationCenter';
import { QuickLook } from './QuickLook';
import { Spotlight } from './Spotlight';
import './overlays.css';

// Shell mode: the switcher lists other apps too, and Mission Control shows real windows.
const ShellSwitcher = lazy(() => import('../native/switcher').then((m) => ({ default: m.ShellSwitcher })));
const ShellMission = lazy(() => import('../native/mission').then((m) => ({ default: m.ShellMission })));

export default function Overlays() {
  // Draws Launchpad's blurred desktop picture ahead of time (once per picture and
  // screen size), so it is there the moment Launchpad opens.
  useBlurredWallpaper();
  return (
    <>
      {isShellMode ? <ShellMission /> : <MissionControl />}
      <Launchpad />
      <ControlCenter />
      <NotificationCenter />
      <Spotlight />
      {isShellMode ? <ShellSwitcher /> : <AppSwitcher />}
      <QuickLook />
      {!isShellMode && <HotCorners />}
    </>
  );
}
