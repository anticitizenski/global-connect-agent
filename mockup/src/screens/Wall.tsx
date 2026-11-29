import { useMemo, useRef, useState } from 'react';
import { Check, X, Info } from 'lucide-react';
import type { Route } from '../lib/store';
import { gsap, rise, count, token } from '../lib/motion';
import { useScene } from '../lib/mock';
import {
  GROUPS, OURS, OPEN, AUTO_ID, NOW, MARKERS, BUGS, HOURS, SPAN, fmtClock, testsAt, stateAt, TESTS_FINAL, PROOF,
  type Status, type Detail as DetailT,
} from '../data/wall';
import './wall.css';

// tile colours come from the palette's tokens, resolved when a timeline is built (GSAP tweens them)
const COLOR_TOKEN: Record<Status, string> = { pass: '--color-success', fail: '--color-danger', grey: '--color-band' };
const STATUS_LABEL: Record<Status, string> = { pass: 'Pass', fail: 'Fail', grey: 'Not covered yet' };

// history pacing: minutes after 18:00 → seconds on the timeline (piecewise linear, slower around the two key moments)
const T0 = 1.05;
const KNOTS: [number, number][] = [[0, 0], [33, 1.25], [33, 1.7], [210, 3.9], [210, 4.35], [242, 5.55], [415, 7.7]];
function m2s(m: number) {
  for (let i = 1; i < KNOTS.length; i++) {
    const [m0, s0] = KNOTS[i - 1], [m1, s1] = KNOTS[i];
    if (m <= m1 && m1 > m0) return T0 + s0 + ((m - m0) / (m1 - m0)) * (s1 - s0);
    if (m <= m1 && m1 === m0) return T0 + s0;
  }
  return T0 + KNOTS[KNOTS.length - 1][1];
}

const ALL = [...OPEN.map((t) => ({ id: t.id, group: 'Official · open', status: t.status, detail: t.detail })),
  ...OURS.map((t) => ({ id: t.id, group: `${t.group.letter} · ${t.group.name}`, status: t.status, detail: t.detail }))];
const BY_ID = new Map(ALL.map((t) => [t.id, t]));

export function Wall({ route }: { route: Route }) {
  const history = route.state === 'history';
  const scope = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [pinned, setPinned] = useState<string | null>(null);
  const selId = history ? null : hover ?? pinned ?? AUTO_ID;
  const touched = hover !== null || pinned !== null;

  const passRef = useRef<HTMLSpanElement>(null);
  const failRef = useRef<HTMLSpanElement>(null);
  const greyRef = useRef<HTMLSpanElement>(null);
  const openRef = useRef<HTMLSpanElement>(null);
  const clockRef = useRef<HTMLDivElement>(null);
  const testsRef = useRef<HTMLSpanElement>(null);
  const bugsRef = useRef<HTMLSpanElement>(null);
  const headRef = useRef<HTMLDivElement>(null);
  const fillRef = useRef<HTMLDivElement>(null);

  const groupCounts = useMemo(() => Object.fromEntries(GROUPS.map((g) => {
    const ts = OURS.filter((t) => t.group.key === g.key);
    return [g.key, { pass: ts.filter((t) => t.status === 'pass').length, n: ts.length }];
  })), []);

  useScene(`wall/${route.state}`, scope, (tl) => {
    const q = gsap.utils.selector(scope);
    const waveStagger = (spread: number) => (_i: number, el: Element) => Number((el as HTMLElement).dataset.wave) * spread;

    rise(tl, q('.wl-head > *'), 0, { stagger: 0.08 });
    rise(tl, q('.wl-band-head'), 0.08, { stagger: 0.22 });
    tl.fromTo(q('.wo'), { y: 10, autoAlpha: 0 }, { y: 0, autoAlpha: 1, duration: 0.42, stagger: 0.035, ease: 'out' }, 0.12);
    rise(tl, q('.wl-group-head'), 0.3, { stagger: 0.04 });
    rise(tl, q('.wl-side'), 0.2, { y: 0 });

    if (!history) {
      // scale-in wave from the top-left, then the colour lands on the same wave
      tl.fromTo(q('.wt'), { scale: 0.35, autoAlpha: 0 }, { scale: 1, autoAlpha: 1, duration: 0.42, ease: 'out', stagger: waveStagger(1.0) }, 0.34);
      tl.fromTo(q('.wt-fill'), { scale: 0, opacity: 0 }, { scale: 1, opacity: 1, duration: 0.36, ease: 'out', stagger: waveStagger(1.0) }, 0.52);
      tl.fromTo(q('.wo-ico .ok'), { scale: 0, rotate: -30 }, { scale: 1, rotate: 0, duration: 0.4, stagger: 0.035, ease: 'out' }, 0.42);
      count(tl, openRef.current, NOW.open, 0.3, { duration: 0.9 });
      count(tl, passRef.current, NOW.pass, 0.4, { duration: 1.5 });
      count(tl, failRef.current, NOW.fail, 0.9, { duration: 0.9 });
      count(tl, greyRef.current, NOW.grey, 0.9, { duration: 0.9 });
      tl.fromTo(q('.wt.is-sel'), { '--ring': 0 }, { '--ring': 1, duration: 0.4, ease: 'out' }, 0.95);
      tl.fromTo(q('.wd > *'), { y: 10, autoAlpha: 0 }, { y: 0, autoAlpha: 1, duration: 0.46, stagger: 0.05, ease: 'out' }, 1.0);
      rise(tl, q('.wl-honest, .wl-legend.cell'), 1.75);
      rise(tl, q('.wl-proof'), 1.0);
      tl.addLabel('end', 2.6);
      return undefined;
    }

    // ---------------- history: the evening replayed ----------------
    tl.fromTo(q('.wt'), { scale: 0.5, autoAlpha: 0 }, { scale: 1, autoAlpha: 1, duration: 0.36, ease: 'out', stagger: waveStagger(0.45) }, 0.3);
    rise(tl, q('.wl-honest, .wl-proof, .wl-legend.cell'), 0.6);
    rise(tl, q('.ev-top > *'), 0.35, { stagger: 0.06 });
    rise(tl, q('.ev-hour'), 0.45, { stagger: 0.03 });
    tl.fromTo(q('.ev-track'), { scaleY: 0, autoAlpha: 0 }, { scaleY: 1, autoAlpha: 1, transformOrigin: 'top center', duration: 0.7, ease: 'out' }, 0.4);
    tl.fromTo(q('.ev-marker'), { autoAlpha: 0, x: -6 }, { autoAlpha: 0.42, x: 0, duration: 0.4, stagger: 0.08 }, 0.6);
    tl.fromTo(q('.ev-play'), { autoAlpha: 0 }, { autoAlpha: 1, duration: 0.3 }, 0.8);

    // one recolour tween per state change, positioned by the clock: green waves, a red ripple at the API change
    const tiles = q('.wt') as HTMLElement[];
    tiles.forEach((el) => {
      const t = OURS[Number(el.dataset.i)];
      const fill = el.firstElementChild as HTMLElement;
      for (const e of t.events) {
        const at = m2s(e.m);
        tl.to(fill, { backgroundColor: token(COLOR_TOKEN[e.s]), opacity: 1, duration: 0.28, ease: 'out' }, at);
        tl.to(el, { keyframes: [{ scale: e.s === 'pass' ? 1.42 : 1.28, duration: 0.09, ease: 'out' }, { scale: 1, duration: 0.5, ease: 'land' }] }, at);
        if (e.s === 'pass') {
        } else {
        }
      }
    });
    (q('.wo') as HTMLElement[]).forEach((el) => {
      const t = OPEN[Number(el.dataset.i)];
      const ok = el.querySelector('.ok'), bad = el.querySelector('.bad');
      for (const e of t.events) {
        const at = m2s(e.m);
        tl.to(el, { '--c': token(COLOR_TOKEN[e.s]), duration: 0.3, ease: 'out' }, at);
        tl.to(el, { keyframes: [{ scale: 1.06, duration: 0.09 }, { scale: 1, duration: 0.45, ease: 'land' }] }, at);
        tl.to(ok, { autoAlpha: e.s === 'pass' ? 1 : 0, duration: 0.2 }, at);
        tl.to(bad, { autoAlpha: e.s === 'pass' ? 0 : 1, duration: 0.2 }, at);
      }
    });

    // markers light up as the playhead reaches them
    (q('.ev-marker') as HTMLElement[]).forEach((el, i) => {
      const at = m2s(MARKERS[i].m);
      tl.to(el, { autoAlpha: 1, duration: 0.3 }, at);
      tl.to(el.querySelector('.ev-pin'), { backgroundColor: token(MARKERS[i].tone), borderColor: token(MARKERS[i].tone), duration: 0.25 }, at);
      tl.fromTo(el.querySelector('.ev-pin'), { scale: 1 }, { keyframes: [{ scale: 1.9, duration: 0.12 }, { scale: 1, duration: 0.5, ease: 'out' }] }, at);
    });

    // the clock drives the playhead, counters and bug ticks
    const ticks = q('.ev-bug') as HTMLElement[];
    const groupEls = q('.wl-group-n') as HTMLElement[];
    const clock = { m: 0 };
    const draw = () => {
      const m = clock.m;
      if (clockRef.current) clockRef.current.textContent = fmtClock(m);
      const pct = `${(m / SPAN) * 100}%`;
      if (headRef.current) headRef.current.style.top = pct;
      if (fillRef.current) fillRef.current.style.height = pct;
      let p = 0, f = 0, g = 0, o = 0;
      for (const t of OURS) { const s = stateAt(t, m); if (s === 'pass') p++; else if (s === 'fail') f++; else g++; }
      for (const t of OPEN) if (stateAt(t, m) === 'pass') o++;
      groupEls.forEach((el) => {
        const key = el.dataset.g!;
        let gp = 0;
        for (const t of OURS) if (t.group.key === key && stateAt(t, m) === 'pass') gp++;
        el.firstChild!.textContent = String(gp);
      });
      if (passRef.current) passRef.current.textContent = String(p);
      if (failRef.current) failRef.current.textContent = String(f);
      if (greyRef.current) greyRef.current.textContent = String(g);
      if (openRef.current) openRef.current.textContent = String(o);
      if (testsRef.current) testsRef.current.textContent = String(testsAt(m));
      let fixed = 0;
      ticks.forEach((el, i) => { const on = BUGS[i] <= m; if (on) fixed++; el.style.opacity = on ? '1' : '0.22'; el.style.background = on ? 'var(--sold)' : 'var(--ink-3)'; });
      if (bugsRef.current) bugsRef.current.textContent = String(fixed);
    };
    draw();
    for (let i = 1; i < KNOTS.length; i++) {
      const [m0, s0] = KNOTS[i - 1], [m1, s1] = KNOTS[i];
      if (m1 === m0) continue;
      tl.fromTo(clock, { m: m0 }, { m: m1, duration: s1 - s0, ease: 'none', onUpdate: draw, immediateRender: false }, T0 + s0);
    }
    tl.set({}, {}, T0 + KNOTS[KNOTS.length - 1][1] + 0.9);
    return undefined;
  }, [route.state]);

  const sel = selId ? BY_ID.get(selId) : undefined;

  return (
    <div className="wl" ref={scope} data-state={route.state}>
      <header className="wl-head">
        <div className="wl-title">
          <h1>{history ? 'The evening, replayed' : 'Tested before it counts'}</h1>
        </div>
        <div className="wl-counters">
          <Counter refEl={openRef} total="/10" label="Open · live" tone="var(--sold)" init={history ? 6 : 0} />
          <Counter refEl={passRef} total="/130" label="Ours passing" tone="var(--sold)" init={0} />
          <Counter refEl={failRef} label="Failing" tone="var(--violation)" init={0} />
          <Counter refEl={greyRef} label="Not covered" tone="var(--ink-2)" init={0} />
        </div>
      </header>

      <div className="wl-body">
        <section className="wl-wall" aria-label="Scenarios">
          <div className="wl-band-head">
            <span className="label wl-band-title">Official · scored by the sandbox</span>
            <span className="wl-live"><span className="wl-live-dot" />Live sandbox</span>
            <span className="wl-band-note">10 open + 6 hidden · 25 of 100 points</span>
          </div>
          <div className="wl-open">
            {OPEN.map((t, i) => (
              <button key={t.id} className={`wo${selId === t.id ? ' is-sel' : ''}`} data-i={i} data-init={history ? t.init : t.status}
                onPointerEnter={history ? undefined : () => setHover(t.id)} onPointerLeave={history ? undefined : () => setHover(null)}
                onClick={history ? undefined : () => setPinned(t.id)} aria-label={`${t.id} ${t.detail.title}`}>
                <span className="wo-top">
                  <span className="mono wo-id">{t.id}</span>
                  <span className="wo-ico" aria-hidden><Check className="ok" size={15} strokeWidth={3} /><X className="bad" size={15} strokeWidth={3} /></span>
                </span>
                <span className="wo-title">{t.short}</span>
              </button>
            ))}
          </div>

          <div className="wl-band-head">
            <span className="label wl-band-title">Ours · local twin</span>
            <span className="wl-proof" title="Measured on the local twin">
              <span className="wl-proof-t">Every failure becomes a test</span>
              <span><b className="mono">{PROOF.failures}</b><span>failures →<span className="lw"> fixed, kept as</span> tests</span></span>
              <span><b className="mono">{PROOF.tests}</b><span><span className="lw">offline </span>tests</span></span>
            </span>
          </div>
          <div className="wl-ours">
            <div className="wl-groups">
              {GROUPS.map((g) => (
                <div key={g.key} className={`wl-group g-${g.letter}`}>
                  <div className="wl-group-head">
                    <span className="wl-group-name"><b>{g.letter}</b>{g.name}</span>
                    <span className="mono wl-group-n" data-g={g.key}><span>{groupCounts[g.key].pass}</span>/{groupCounts[g.key].n}</span>
                  </div>
                  <div className="wl-tiles">
                    {OURS.map((t, i) => t.group.key !== g.key ? null : (
                      <button key={t.id} className={`wt${selId === t.id ? ' is-sel' : ''}`} data-i={i} data-wave={t.wave.toFixed(3)}
                        data-init={history ? t.init : t.status} title={history ? `${t.id} · ${t.detail.title}` : undefined}
                        onPointerEnter={history ? undefined : () => setHover(t.id)} onPointerLeave={history ? undefined : () => setHover(null)}
                        onClick={history ? undefined : () => setPinned(t.id)} aria-label={`${t.id} ${t.detail.title}: ${STATUS_LABEL[t.status]}`}>
                        {(history || t.status !== 'grey') && <span className="wt-fill" />}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
              <span className="wl-legend cell">
                <span><i className="lg-pass" />Pass</span>
                <span><i className="lg-fail" />Fail</span>
                <span><i className="lg-grey" />Not covered yet</span>
              </span>
              <div className="wl-honest">
                <span className="wl-legend">
                  <span><i className="lg-pass" />Pass</span>
                  <span><i className="lg-fail" />Fail</span>
                  <span><i className="lg-grey" />Not covered yet</span>
                </span>
                <p>
                  <Info size={18} aria-hidden />
                  <span>Only the 10 open scenarios score. The 130 are our guesses at the hidden 6.</span>
                </p>
              </div>
            </div>
          </div>
        </section>

        <aside className="wl-side panel" aria-label={history ? 'The evening' : 'Scenario detail'}>
          {history ? (
            <Evening clockRef={clockRef} testsRef={testsRef} bugsRef={bugsRef} headRef={headRef} fillRef={fillRef} />
          ) : sel ? (
            <Detail key={sel.id} id={sel.id} group={sel.group} status={sel.status} d={sel.detail} swap={touched} />
          ) : null}
        </aside>
      </div>
    </div>
  );
}

function Counter({ refEl, total, label, tone, init }: { refEl: React.RefObject<HTMLSpanElement | null>; total?: string; label: string; tone: string; init: number }) {
  return (
    <div className="wl-counter">
      <span className="label">{label}</span>
      <span className="mono v"><span ref={refEl} style={{ color: tone }}>{init}</span>{total && <span className="faint">{total}</span>}</span>
    </div>
  );
}

function Detail({ id, group, status, d, swap }: { id: string; group: string; status: Status; d: DetailT; swap: boolean }) {
  return (
    <div className={`wd${swap ? ' swap' : ''}`}>
      <div className="wd-top">
        <span className="wd-stamp" data-s={status}>{status === 'pass' ? <Check size={13} strokeWidth={3} aria-hidden /> : status === 'fail' ? <X size={13} strokeWidth={3} aria-hidden /> : null}{STATUS_LABEL[status]}</span>
        <span className="mono wd-id">{id}</span>
        <span className="wd-group">{group}</span>
      </div>
      <div className="wd-head">
        <h2 className="wd-title">{d.title}</h2>
        {d.sub && <p className="mono wd-sub">{d.sub}</p>}
      </div>
      {d.correct.length > 0 && (
        <div className="wd-block">
          <span className="label">Correct behaviour</span>
          <ul className="wd-correct">{d.correct.map((c) => <li key={c}><Check size={14} strokeWidth={2.6} aria-hidden /><span>{c}</span></li>)}</ul>
        </div>
      )}
      {d.checks > 0 && (
        <div className="wd-checks">
          <span className="wd-ticks" aria-hidden>{Array.from({ length: d.checks }, (_, i) => <i key={i} data-s={status === 'fail' && i === 1 ? 'fail' : status === 'grey' ? 'grey' : 'pass'} />)}</span>
          <span className="wd-checks-t">{status === 'grey' ? `${d.checks} checks written, no test yet` : status === 'fail' ? `${d.checks - 1} of ${d.checks} checks pass` : `${d.checks} of ${d.checks} checks pass`}</span>
        </div>
      )}
    </div>
  );
}


function Evening({ clockRef, testsRef, bugsRef, headRef, fillRef }: {
  clockRef: React.RefObject<HTMLDivElement | null>; testsRef: React.RefObject<HTMLSpanElement | null>; bugsRef: React.RefObject<HTMLSpanElement | null>;
  headRef: React.RefObject<HTMLDivElement | null>; fillRef: React.RefObject<HTMLDivElement | null>;
}) {
  return (
    <div className="ev">
      <div className="ev-top">
        <span className="label">The evening · Istanbul time</span>
        <div className="ev-clock mono" ref={clockRef}>18:00</div>
        <div className="ev-stats">
          <span><b className="mono" ref={testsRef}>{testsAt(0)}</b><span className="faint">/{TESTS_FINAL}</span> offline tests</span>
          <span><b className="mono" ref={bugsRef}>0</b><span className="faint">/{BUGS.length}</span> failures fixed</span>
        </div>
      </div>
      <div className="ev-line">
        {HOURS.map((m) => (
          <span key={m} className="ev-hour mono" style={{ top: `${(m / SPAN) * 100}%` }}>{fmtClock(m)}</span>
        ))}
        <div className="ev-track"><div className="ev-fill" ref={fillRef} /></div>
        <div className="ev-bugs" aria-hidden>
          {BUGS.map((m, i) => <i key={i} className="ev-bug" style={{ top: `${(m / SPAN) * 100}%` }} />)}
        </div>
        {MARKERS.map((mk) => (
          <div key={mk.m} className="ev-marker" style={{ top: `${(mk.m / SPAN) * 100}%` }}>
            <span className="ev-pin" />
            <div className="ev-mk-text">
              <span className="ev-mk-title">{mk.title}</span>
              <span className="ev-mk-sub">{mk.sub}</span>
            </div>
          </div>
        ))}
        <div className="ev-play" ref={headRef}><span className="ev-play-dot" /></div>
      </div>
    </div>
  );
}
