// Корневой компонент: каркас окна и анимированная смена экранов.
import { useState } from 'react';
import { Welcome } from './screens/Welcome';
import { Sidebar, StatusBar, TitleBar } from './components/Shell';
import { Toasts } from './components/ui';
import { Apps } from './screens/Apps';
import { Connections } from './screens/Connections';
import { Home } from './screens/Home';
import { Profiles } from './screens/Profiles';
import { Rules } from './screens/Rules';
import { Servers } from './screens/Servers';
import { Settings } from './screens/Settings';
import { useHalo, type Screen } from './store';

const SCREENS: Record<Exclude<Screen, 'welcome'>, () => JSX.Element | null> = {
  home: Home,
  servers: Servers,
  rules: Rules,
  apps: Apps,
  profiles: Profiles,
  connections: Connections,
  settings: Settings,
};

export function App() {
  const { toasts, closeToast, state } = useHalo();
  return (
    <div className="window">
      <TitleBar />
      {state && <Workspace />}
      <Toasts items={toasts} onClose={closeToast} />
    </div>
  );
}

function Workspace() {
  const { state, screen, go } = useHalo();
  const [first, setFirst] = useState(() => {
    if (!state?.firstLaunch || state.profiles.length || screen !== 'home') return false;
    try { return localStorage.getItem('halo:welcomed') !== '1'; } catch { return true; }
  });
  if (screen === 'welcome' || (first && !state?.profiles.length)) {
    const leave = (next: Screen) => {
      if (screen !== 'welcome') {
        try { localStorage.setItem('halo:welcomed', '1'); } catch { /* session only */ }
        setFirst(false);
      }
      go(next);
    };
    return <Welcome onClose={() => leave('home')} onAdd={() => leave('profiles')} />;
  }
  const Current = SCREENS[screen];
  return (
    <>
      <div className="body">
        <Sidebar />
        <main className="content">
          <div key={screen} className="page page-in"><Current /></div>
        </main>
      </div>
      <StatusBar />
    </>
  );
}
