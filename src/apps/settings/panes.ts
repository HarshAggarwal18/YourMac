import {
  Accessibility,
  BatteryFull,
  Bell,
  Bluetooth,
  Image,
  Keyboard,
  Lock,
  Monitor,
  Moon,
  Palette,
  PanelBottom,
  Settings,
  SlidersHorizontal,
  Users,
  Volume2,
  Wifi,
  type LucideIcon,
} from 'lucide-react';

export interface PaneDef {
  id: string;
  title: string;
  icon: LucideIcon;
  color: string;
  keywords: string[];
  group: number;
}

/** System Settings panes, grouped like the sidebar. Also searched by Spotlight. */
export const PANES: PaneDef[] = [
  { id: 'network', title: 'Wi‑Fi', icon: Wifi, color: '#0a84ff', keywords: ['network', 'internet', 'wifi', 'connection'], group: 0 },
  { id: 'bluetooth', title: 'Bluetooth', icon: Bluetooth, color: '#0a84ff', keywords: ['devices', 'headphones'], group: 0 },
  { id: 'notifications', title: 'Notifications', icon: Bell, color: '#ff3b30', keywords: ['alerts', 'banners'], group: 1 },
  { id: 'sound', title: 'Sound', icon: Volume2, color: '#ff2d55', keywords: ['volume', 'audio'], group: 1 },
  { id: 'focus', title: 'Focus', icon: Moon, color: '#5e5ce6', keywords: ['do not disturb', 'dnd'], group: 1 },
  { id: 'general', title: 'General', icon: Settings, color: '#8e8e93', keywords: ['about', 'storage', 'version', 'reset'], group: 2 },
  { id: 'appearance', title: 'Appearance', icon: Palette, color: '#1c1c1e', keywords: ['dark mode', 'light mode', 'accent', 'theme', 'color', 'colour', 'tint', 'icon style', 'clear', 'tinted', 'icons', 'custom icon', 'icon pack', 'pointer pack', 'deep theme', 'windhawk', 'file explorer'], group: 2 },
  { id: 'accessibility', title: 'Accessibility', icon: Accessibility, color: '#0a84ff', keywords: ['reduce motion', 'transparency', 'contrast'], group: 2 },
  { id: 'controlcenter', title: 'Control Center', icon: SlidersHorizontal, color: '#8e8e93', keywords: ['menu bar', 'clock', 'battery percentage'], group: 2 },
  { id: 'desktop', title: 'Desktop & Dock', icon: PanelBottom, color: '#1c1c1e', keywords: ['dock', 'magnification', 'minimize', 'hot corners', 'windows', 'tiling', 'window buttons', 'traffic lights', 'corners', 'borders', 'snap', 'shake', 'windows dark mode', 'taskbar'], group: 2 },
  { id: 'displays', title: 'Displays', icon: Monitor, color: '#0a84ff', keywords: ['brightness', 'night shift', 'resolution'], group: 2 },
  { id: 'wallpaper', title: 'Wallpaper', icon: Image, color: '#32ade6', keywords: ['background', 'desktop picture'], group: 2 },
  { id: 'battery', title: 'Battery', icon: BatteryFull, color: '#34c759', keywords: ['power', 'charge'], group: 3 },
  { id: 'lockscreen', title: 'Lock Screen', icon: Lock, color: '#1c1c1e', keywords: ['login', 'start up', 'boot'], group: 3 },
  { id: 'users', title: 'Users & Groups', icon: Users, color: '#8e8e93', keywords: ['name', 'account', 'avatar', 'profile'], group: 3 },
  { id: 'keyboard', title: 'Keyboard', icon: Keyboard, color: '#8e8e93', keywords: ['shortcuts', 'keys', 'command', 'ctrl'], group: 4 },
];
