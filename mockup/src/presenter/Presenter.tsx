import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, RotateCcw } from 'lucide-react';
import { go, setPresenting, useRoute } from '../lib/store';
import { gsap } from '../lib/motion';
import { currentTimeline } from '../lib/mock';
import { SCRIPT } from './script';
import './presenter.css';

/** Caption bar for the stage demo. Arrows / space move through SCRIPT; Esc leaves; R replays the step. */
export function Presenter() {
  const route = useRoute();
  const same = (s: { screen: string; state: string; arg?: string }) => s.screen === route.screen && s.state === route.state && (s.arg ?? (route.screen === 'customer' ? 'chat' : undefined)) === route.arg;
  const found = SCRIPT.findIndex(same);
  const [i, setI] = useState(found >= 0 ? found : 0);
  const sayRef = useRef<HTMLParagraphElement>(null);
  const step = SCRIPT[i];

  // the step drives the screen; a screen picked by hand (nav, keys) moves the step to match
  useEffect(() => {
    if (!same(step)) go(step.screen, step.state, step.arg);
  }, [i]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const k = SCRIPT.findIndex(same);
    if (k >= 0 && k !== i) setI(k);
  }, [route.screen, route.state, route.arg]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const el = sayRef.current; if (!el) return;
    const tw = gsap.fromTo(el, { autoAlpha: 0, y: 6 }, { autoAlpha: 1, y: 0, duration: 0.46, ease: 'out' });
    return () => { tw.kill(); };
  }, [i]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (['ArrowRight', ' ', 'PageDown', 'Enter'].includes(e.key)) { e.preventDefault(); setI((v) => Math.min(SCRIPT.length - 1, v + 1)); }
      else if (['ArrowLeft', 'PageUp', 'Backspace'].includes(e.key)) { e.preventDefault(); setI((v) => Math.max(0, v - 1)); }
      else if (e.key === 'Escape') setPresenting(false);
      else if (e.key === 'r' || e.key === 'R') currentTimeline()?.restart();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [step]);

  return (
    <div className="pr" role="region" aria-label="Presenter">
      <div className="pr-main">
        <div className="pr-step mono">{String(i + 1).padStart(2, '0')}<span className="faint">/{SCRIPT.length}</span></div>
        <div className="pr-text">
          <div className="pr-title">{step.title}</div>
          <p className="pr-say" ref={sayRef}>{step.say}</p>
        </div>
        <div className="pr-badge"><span className="pr-rec" />Replay · sample data</div>
        <div className="pr-ctrl">
          <button onClick={() => setI((v) => Math.max(0, v - 1))} aria-label="Previous step" disabled={i === 0}><ChevronLeft size={18} /></button>
          <button onClick={() => currentTimeline()?.restart()} aria-label="Replay step"><RotateCcw size={16} /></button>
          <button onClick={() => setI((v) => Math.min(SCRIPT.length - 1, v + 1))} aria-label="Next step" disabled={i === SCRIPT.length - 1}><ChevronRight size={18} /></button>
        </div>
      </div>
      <div className="pr-dots" aria-hidden>
        {SCRIPT.map((s, k) => <span key={k} data-on={k === i ? '1' : k < i ? 'd' : '0'} />)}
      </div>
    </div>
  );
}
