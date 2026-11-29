import { Component, lazy, Suspense, useEffect, type ComponentType, type ReactNode } from 'react';
import { Shell } from './components/Shell';
import { useRoute, go, SCREENS, setPresenting, usePresenting, type Route, type ScreenId } from './lib/store';
import { Presenter } from './presenter/Presenter';

// Each screen is its own chunk: a broken screen cannot take the whole console down.
const load = (name: string, f: () => Promise<Record<string, ComponentType<{ route: Route }>>>) =>
  lazy(() => f().then((m) => ({ default: m[name] })));

const VIEWS: Record<ScreenId, ComponentType<{ route: Route }>> = {
  run: load('Run', () => import('./screens/Run')),
  customer: load('Customer', () => import('./screens/Customer')),
  proof: load('Proof', () => import('./screens/Proof')),
};

class Boundary extends Component<{ children: ReactNode; k: string }, { err: string | null }> {
  state = { err: null as string | null };
  static getDerivedStateFromError(e: unknown) { return { err: String(e) }; }
  componentDidCatch(e: unknown) {
    // a screen file of an older version (a new one was published meanwhile): load the new version once
    if (/dynamically imported module|Importing a module script failed|error loading dynamically/i.test(String(e))) {
      let last = 0;
      try { last = Number(sessionStorage.getItem('muztahtasi-reloaded') ?? 0); } catch { /* storage blocked */ }
      if (Date.now() - last > 30000) { try { sessionStorage.setItem('muztahtasi-reloaded', String(Date.now())); } catch { /* blocked */ } location.reload(); }
    }
  }
  componentDidUpdate(prev: { k: string }) { if (prev.k !== this.props.k && this.state.err) this.setState({ err: null }); }
  render() {
    if (this.state.err) return <div style={{ padding: 32 }} className="faint">This screen could not load. <span className="mono">{this.state.err.slice(0, 160)}</span></div>;
    return this.props.children;
  }
}

export function App() {
  const route = useRoute();
  const presenting = usePresenting();
  const View = VIEWS[route.screen];

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement) return;
      if (e.key === 'p' || e.key === 'P') { setPresenting(!presenting); return; }
      if (presenting) return; // presenter owns the keys
      const n = Number(e.key);
      if (n >= 1 && n <= SCREENS.length) go(SCREENS[n - 1].id);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [presenting]);

  // Proof is one scrolling page: moving between its sections must not remount it
  const k = route.screen === 'proof' ? 'proof' : `${route.screen}/${route.state}/${route.arg ?? ''}`;
  return (
    <Shell route={route} footer={presenting ? <Presenter /> : null}>
      <Boundary k={k}>
        <Suspense fallback={null}>
          <View key={k} route={route} />
        </Suspense>
      </Boundary>
    </Shell>
  );
}
