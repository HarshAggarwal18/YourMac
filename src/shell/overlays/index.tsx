import { AppSwitcher } from './AppSwitcher';
import { ControlCenter } from './ControlCenter';
import { HotCorners } from './HotCorners';
import { Launchpad } from './Launchpad';
import { MissionControl } from './MissionControl';
import { NotificationCenter } from './NotificationCenter';
import { QuickLook } from './QuickLook';
import { Spotlight } from './Spotlight';
import './overlays.css';

export default function Overlays() {
  return (
    <>
      <MissionControl />
      <Launchpad />
      <ControlCenter />
      <NotificationCenter />
      <Spotlight />
      <AppSwitcher />
      <QuickLook />
      <HotCorners />
    </>
  );
}
