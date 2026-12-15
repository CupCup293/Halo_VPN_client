import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { MotionConfig, MotionGlobalConfig } from 'framer-motion';
import { App } from './App';
import { HaloProvider } from './store';
// Шрифты вшиты в приложение: без интернета (и без доступа к Google Fonts) интерфейс выглядит так же.
import '@fontsource-variable/manrope';
import '@fontsource-variable/jetbrains-mono';
import './styles.css';
import { installMock } from './mock';

if (!window.halo) installMock();
// ?static — без анимаций (для скриншотов и слабых машин).
if (new URLSearchParams(location.search).has('static')) {
  MotionGlobalConfig.skipAnimations = true;
  document.documentElement.dataset.static = 'true';
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <MotionConfig reducedMotion="user">
      <HaloProvider>
        <App />
      </HaloProvider>
    </MotionConfig>
  </StrictMode>,
);
