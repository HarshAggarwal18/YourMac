import { createRoot } from 'react-dom/client';
import '@fontsource-variable/inter';
import '@fontsource-variable/jetbrains-mono';
import './styles/tokens.css';
import './styles/base.css';
import './styles/apps.css';

const root = createRoot(document.getElementById('root')!);
document.documentElement.dataset.theme = 'light';

if (location.hash === '#icons') {
  void import('./dev/IconSheet').then(({ IconSheet }) => root.render(<IconSheet />));
} else {
  void import('./App').then(({ App }) => root.render(<App />));
}
