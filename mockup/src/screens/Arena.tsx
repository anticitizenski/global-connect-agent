import { useEffect, useRef, useState } from 'react';
import { Check, X, ChevronRight, Sparkles, Flag, Gavel, PenLine, Bot, BookOpen, TrendingDown } from 'lucide-react';
import type { Route } from '../lib/store';
import { gsap, SplitText, rise, count, D, token } from '../lib/motion';
import { useScene } from '../lib/mock';
import { Monogram } from '../components/ui';
import {
  ROUND, KEPT, REJECTED, AUTHOR, TURNS, CHECKS, RUBRIC, LESSON_GOOD, LESSON_OVERFIT, GATE, LEDGER, CURVE, PROOF,
} from '../data/arena';
import './arena.css';

type State = 'round' | 'accepted' | 'rejected';

function useViewport() {
  const [v, set] = useState(() => `${window.innerWidth}x${window.innerHeight}`);
  useEffect(() => {
    const f = () => set(`${window.innerWidth}x${window.innerHeight}`);
    window.addEventListener('resize', f);
    return () => window.removeEventListener('resize', f);
  }, []);
  return v;
}

// curve geometry in a 300×120 box: failing share on y, conversations on x
const cy = (p: number) => 112 - (p / 100) * 100;
const C0 = { x: 3, y: cy(CURVE.from) }, C1 = { x: 297, y: cy(CURVE.to) };
const CURVE_D = `M${C0.x},${C0.y} C${C0.x + 105},${C0.y + 2} ${C1.x - 150},${C1.y - 3} ${C1.x},${C1.y}`;

export function Arena({ route }: { route: Route }) {
  const state = route.state as State;
  const lesson = state === 'rejected' ? LESSON_OVERFIT : LESSON_GOOD;
  const scope = useRef<HTMLDivElement>(null);
  const vp = useViewport();
  const keptRef = useRef<HTMLSpanElement>(null);
  const rejRef = useRef<HTMLSpanElement>(null);
  const proofFailRef = useRef<HTMLSpanElement>(null);
  const proofTestRef = useRef<HTMLSpanElement>(null);
  const proofScRef = useRef<HTMLSpanElement>(null);
  const failRef = useRef<HTMLSpanElement>(null);
  const failMiniRef = useRef<HTMLSpanElement>(null);
  const rubricRef = useRef<HTMLSpanElement>(null);
  const trainAfterRef = useRef<HTMLSpanElement>(null);
  const heldAfterRef = useRef<HTMLSpanElement>(null);
  const trainBeforeRef = useRef<HTMLSpanElement>(null);
  const heldBeforeRef = useRef<HTMLSpanElement>(null);
  const after = state === 'rejected' ? { train: GATE.train.rejected, held: GATE.held.rejected } : { train: GATE.train.accepted, held: GATE.held.accepted };

  useScene(`arena/${state}`, scope, (tl) => {
    const q = gsap.utils.selector(scope);
    const root = scope.current!;

    // ---------- the round ----------
    rise(tl, q('.ar-head > *'), 0, { stagger: 0.08 });
    count(tl, proofFailRef.current, PROOF.failures, 0.2, { duration: 1.3 });
    count(tl, proofTestRef.current, PROOF.tests, 0.2, { duration: 1.3 });
    count(tl, proofScRef.current, PROOF.scenarios, 0.2, { duration: 1.3 });
    rise(tl, q('.ar-cell'), 0.08, { stagger: 0.06 });
    tl.fromTo(q('.ar-arrow'), { scale: 0, autoAlpha: 0 }, { scale: 1, autoAlpha: 1, duration: D.small, stagger: 0.1, ease: 'out' }, 0.4);

    // long-run curve
    tl.fromTo(q('.cv-path'), { drawSVG: '0%' }, { drawSVG: '100%', duration: 1.5, ease: 'soft' }, 0.45);
    tl.fromTo(q('.cv-area'), { autoAlpha: 0 }, { autoAlpha: 1, duration: 0.8 }, 1.2);
    tl.fromTo(q('.cv-dot.a'), { scale: 0, autoAlpha: 0 }, { scale: 1, autoAlpha: 1, duration: D.small, ease: 'out' }, 0.45);
    tl.fromTo(q('.cv-dot.b'), { scale: 0, autoAlpha: 0 }, { scale: 1, autoAlpha: 1, duration: D.small, ease: 'out' }, 1.85);
    rise(tl, q('.cv-tag'), 0.5, { stagger: 1.3 });
    count(tl, failRef.current, CURVE.to, 0.45, { from: CURVE.from, digits: 1, duration: 1.5, suffix: '%' });
    count(tl, failMiniRef.current, CURVE.to, 0.45, { from: CURVE.from, digits: 1, duration: 1.5, suffix: '%' });
    rise(tl, q('.gt-curve'), 0.4);

    // author invents the customer
    rise(tl, q('.au-persona'), 0.6);
    const brief = q('.au-brief p')[0] as HTMLElement | undefined;
    if (brief) {
      const split = SplitText.create(brief, { type: 'words' });
      tl.fromTo(brief.parentElement, { autoAlpha: 0 }, { autoAlpha: 1, duration: 0.2 }, 0.85);
      tl.fromTo(split.words, { autoAlpha: 0, y: 4 }, { autoAlpha: 1, y: 0, duration: 0.3, stagger: 0.055, ease: 'out' }, 0.9);
    }
    tl.fromTo(q('.au-trait'), { scale: 0.6, autoAlpha: 0 }, { scale: 1, autoAlpha: 1, duration: D.small, stagger: 0.09, ease: 'out' }, 1.75);
    rise(tl, q('.au-trap, .au-aim'), 2.05, { stagger: 0.1 });

    // seller plays it out
    const tAt = [2.35, 2.9, 3.45, 3.85, 4.45];
    (q('.sl-turn') as HTMLElement[]).forEach((el, i) => {
      const fromAgent = el.dataset.by === 'agent';
      tl.fromTo(el, { autoAlpha: 0, y: 10, x: fromAgent ? 10 : -10 }, { autoAlpha: 1, y: 0, x: 0, duration: 0.42, ease: 'out' }, tAt[i]);
    });
    tl.fromTo(q('.sl-twist'), { scale: 1.06, autoAlpha: 0 }, { scale: 1, autoAlpha: 1, duration: 0.16, ease: 'out' }, 4.05);
    tl.to(q('.au-trait.twist'), { keyframes: [{ scale: 1.14, duration: 0.12 }, { scale: 1, duration: 0.4, ease: 'land' }] }, 4.05);

    // judge: code checks tick one by one, one fails
    const rows = q('.jd-row') as HTMLElement[];
    rows.forEach((el, i) => {
      const at = 4.95 + i * 0.17;
      tl.fromTo(el, { autoAlpha: 0, x: -6 }, { autoAlpha: 1, x: 0, duration: 0.3 }, at);
      tl.fromTo(el.querySelector('.jd-ico'), { scale: 0, rotate: -40 }, { scale: 1, rotate: 0, duration: 0.36, ease: 'out' }, at + 0.08);
      if (el.dataset.ok === '0') {
        tl.fromTo(el, { backgroundColor: 'transparent' }, { backgroundColor: token('--color-danger-soft'), duration: 0.3 }, at + 0.12);
        tl.fromTo(el, { x: 0 }, { keyframes: [{ x: -4 }, { x: 4 }, { x: -2 }, { x: 0 }], duration: 0.2, ease: 'none', immediateRender: false }, at + 0.4);
        tl.fromTo(el.querySelector('.jd-note'), { autoAlpha: 0, y: -4 }, { autoAlpha: 1, y: 0, duration: 0.3 }, at + 0.3);
      }
    });
    const failAt = 4.95 + 4 * 0.17 + 0.3;
    tl.fromTo(q('.sl-turn.flagged'), { borderColor: 'transparent' }, { borderColor: token('--color-danger'), duration: 0.3 }, failAt);
    tl.fromTo(q('.sl-flag'), { autoAlpha: 0, y: -4 }, { autoAlpha: 1, y: 0, duration: 0.32 }, failAt + 0.1);
    rise(tl, q('.jd-rubric'), 6.0);
    tl.fromTo(q('.jd-rubric-fill'), { scaleX: 0 }, { scaleX: RUBRIC, transformOrigin: 'left center', duration: 0.9, ease: 'out' }, 6.1);
    count(tl, rubricRef.current, RUBRIC, 6.1, { digits: 2, duration: 0.9 });

    // the lesson is written
    tl.addLabel('lesson', 6.55);
    // the waiting shell fills in: dashed outline → solid card
    tl.fromTo(q('.ls-card'), { '--on': 0 }, { '--on': 1, duration: D.medium, ease: 'out' }, 'lesson');
    tl.fromTo(q('.ls-card'), { scale: 1 }, { keyframes: [{ scale: 1.015, duration: 0.14 }, { scale: 1, duration: 0.4, ease: 'land' }] }, 'lesson');
    tl.to(q('.ls-wait'), { autoAlpha: 0, duration: D.small }, 'lesson');
    rise(tl, q('.ls-top .ar-step'), 'lesson+=0.05');
    tl.fromTo(q('.ls-line .ls-pill'), { scale: 0.5, autoAlpha: 0 }, { scale: 1, autoAlpha: 1, duration: D.small, stagger: 0.45, ease: 'out' }, 'lesson+=0.2');
    (q('.ls-text') as HTMLElement[]).forEach((el, i) => {
      const split = SplitText.create(el, { type: 'words' });
      tl.fromTo(split.words, { autoAlpha: 0 }, { autoAlpha: 1, duration: 0.18, stagger: 0.045 }, `lesson+=${0.3 + i * 0.45}`);
    });
    rise(tl, q('.ls-meta'), 'lesson+=1.2');

    // the gate measures before and holds its breath
    rise(tl, q('.gt-head, .gt-row'), 0.3, { stagger: 0.08 });
    tl.fromTo(q('.gt-vals, .gt-mark'), { autoAlpha: 0 }, { autoAlpha: 1, duration: D.small, stagger: 0.08 }, 'lesson+=1.4');
    tl.fromTo(q('.gt-row.train .gt-fill'), { scaleX: 0 }, { scaleX: GATE.train.before, transformOrigin: 'left center', duration: 0.7, ease: 'out' }, 'lesson+=1.4');
    tl.fromTo(q('.gt-row.held .gt-fill'), { scaleX: 0 }, { scaleX: GATE.held.before, transformOrigin: 'left center', duration: 0.7, ease: 'out' }, 'lesson+=1.48');
    count(tl, trainBeforeRef.current, GATE.train.before, 'lesson+=1.4', { digits: 2, duration: 0.7 });
    count(tl, heldBeforeRef.current, GATE.held.before, 'lesson+=1.48', { digits: 2, duration: 0.7 });
    rise(tl, q('.gt-verdict.wait'), 'lesson+=1.7');
    tl.fromTo(q('.gt-verdict.wait .dots i'), { opacity: 0.2 }, { opacity: 1, duration: 0.3, repeat: 3, yoyo: true, stagger: 0.1, ease: 'sine.inOut' }, 'lesson+=1.8');
    tl.addLabel('gate', 'lesson+=2.3');
    if (state === 'round') return { to: 'gate' };

    // ---------- the decision ----------
    const ok = state === 'accepted';
    tl.to(q('.gt-verdict.wait'), { autoAlpha: 0, y: -6, duration: D.small }, 'gate');
    tl.to(q('.gt-row.train .gt-fill'), { scaleX: after.train, duration: 0.9, ease: 'move' }, 'gate+=0.1');
    tl.to(q('.gt-row.held .gt-fill'), { scaleX: after.held, duration: 0.9, ease: 'move' }, 'gate+=0.25');
    tl.fromTo(q('.gt-row .gt-after'), { autoAlpha: 0 }, { autoAlpha: 1, duration: D.small, stagger: 0.15 }, 'gate+=0.1');
    count(tl, trainAfterRef.current, after.train, 'gate+=0.1', { from: GATE.train.before, digits: 2, duration: 0.9 });
    count(tl, heldAfterRef.current, after.held, 'gate+=0.25', { from: GATE.held.before, digits: 2, duration: 0.9 });
    tl.fromTo(q('.gt-delta'), { scale: 0.4, autoAlpha: 0 }, { scale: 1, autoAlpha: 1, duration: D.small, stagger: 0.12, ease: 'out' }, 'gate+=1.1');
    rise(tl, q('.gt-verdict.done'), 'gate+=1.25');
    tl.to(q('.ls-top .ar-step'), { autoAlpha: 0, duration: 0.12 }, 'gate+=1.3');
    tl.fromTo(q('.ls-stamp'), { scale: 1.06, autoAlpha: 0 }, { scale: 1, autoAlpha: 1, duration: 0.16, ease: 'out' }, 'gate+=1.4');
    tl.fromTo(q('.ls-card'), { x: 0 }, { keyframes: [{ x: -3 }, { x: 3 }, { x: -1.5 }, { x: 0 }], duration: 0.16, ease: 'none', immediateRender: false }, 'gate+=1.56');
    tl.to(q('.gt-row.held .gt-fill'), { backgroundColor: ok ? token('--color-success') : token('--color-danger'), duration: 0.5 }, 'gate+=0.6');

    if (ok) {
      // the card flies into the shared ledger: a slot opens at the top, the oldest visible row steps out
      const card = q('.ls-card')[0] as HTMLElement;
      const slot = q('.lg-row.new')[0] as HTMLElement;
      // the last old row that is actually shown (the compact layout shows two)
      const last = (q('.lg-row:not(.new)') as HTMLElement[]).filter((el) => el.offsetParent !== null).pop()!;
      const flyer = q('.lg-flyer')[0] as HTMLElement;
      if (card && slot && flyer && last) {
        const base = root.getBoundingClientRect();
        const a = card.getBoundingClientRect(), b = slot.getBoundingClientRect();
        const h = b.height, hl = last.getBoundingClientRect().height;
        gsap.set(flyer, { left: b.left - base.left, top: b.top - base.top, width: b.width });
        tl.fromTo(slot, { height: 0, autoAlpha: 0, paddingTop: 0, paddingBottom: 0, borderTopWidth: 0 }, { height: h, paddingTop: 9, paddingBottom: 9, borderTopWidth: 0, duration: 0.55, ease: 'move', immediateRender: true }, 'gate+=1.95');
        tl.fromTo(last, { height: hl, autoAlpha: 1 }, { height: 0, paddingTop: 0, paddingBottom: 0, autoAlpha: 0, duration: 0.55, ease: 'move', immediateRender: false }, 'gate+=1.95');
        const dx = a.left + a.width / 2 - (b.left + b.width / 2), dy = a.top + a.height / 2 - (b.top + b.height / 2);
        tl.fromTo(flyer, { autoAlpha: 0, x: dx, y: dy, scale: 1.08 }, { autoAlpha: 1, duration: 0.2, immediateRender: true }, 'gate+=1.85');
        tl.to(flyer, { motionPath: { path: [{ x: dx, y: dy }, { x: dx * 0.45, y: Math.min(dy, 0) - 70 }, { x: 0, y: 0 }], curviness: 1.25 }, scale: 1, duration: 0.95, ease: 'move' }, 'gate+=1.95');
        tl.set(slot, { autoAlpha: 1 }, 'gate+=2.9');
        tl.to(flyer, { autoAlpha: 0, duration: 0.2 }, 'gate+=2.9');
        tl.to(q('.ls-line, .ls-meta'), { opacity: 0.6, duration: D.medium }, 'gate+=2.6');
      }
      tl.addLabel('end', 'gate+=4.4');
      tl.set({}, {}, 'end');
    } else {
      tl.fromTo(q('.ls-text'), { backgroundSize: '0% 2px' }, { backgroundSize: '100% 2px', duration: 0.45, stagger: 0.14, ease: 'out' }, 'gate+=1.75');
      tl.to(q('.ls-line, .ls-meta'), { opacity: 0.45, duration: D.large, ease: 'out' }, 'gate+=2.1');
      tl.fromTo(q('.lg-unchanged'), { scale: 1.06, autoAlpha: 0 }, { scale: 1, autoAlpha: 1, duration: 0.16, ease: 'out' }, 'gate+=2.3');
      tl.addLabel('end', 'gate+=3.8');
      tl.set({}, {}, 'end');
    }
    return { from: 'gate', to: 'end' };
  }, [state, vp]);

  const trainDelta = after.train - GATE.train.before, heldDelta = after.held - GATE.held.before;

  return (
    <div className="ar" ref={scope} data-state={state}>
      <header className="ar-head">
        <div className="ar-title">
          <span className="ar-kicker"><span className="pill pill-neutral">Round {ROUND}</span><span className="pill pill-info">evaluated, not fine-tuned</span></span>
          <h1>A harder customer, every round</h1>
        </div>
        <div className="ar-proof">
          <div className="ar-proof-n">
            <span><b className="mono" ref={proofFailRef}>{PROOF.failures}</b>failures → tests</span>
            <span><b className="mono" ref={proofTestRef}>{PROOF.tests}</b>offline tests</span>
            <span><b className="mono" ref={proofScRef}>{PROOF.scenarios}</b>scenarios</span>
          </div>
        </div>
      </header>

      <div className="ar-body">
        {/* 1 · author */}
        <section className="ar-cell panel au" aria-label="Author">
          <div className="ar-cell-head">
            <span className="ar-step"><PenLine size={15} aria-hidden /><span className="label">1 · Author</span></span>
          </div>
          <div className="ar-cell-title">
            <h3>An agent that builds the customer</h3>
            <p><span className="au-chip mono">{AUTHOR.model}</span> writes the persona and the trap</p>
          </div>
          <div className="au-persona">
            <Monogram name={AUTHOR.name} size={42} tone="var(--by-customer)" />
            <div>
              <div className="au-name">{AUTHOR.name}</div>
              <div className="au-meta">{AUTHOR.meta}</div>
            </div>
          </div>
          <div className="au-traits">
            {AUTHOR.traits.map((t, i) => <span key={t} className={`au-trait${i === 2 ? ' twist' : ''}`}>{t}</span>)}
          </div>
          <div className="au-trap"><span className="label">The trap</span><p>{AUTHOR.trap}</p></div>
          <div className="au-aim"><span className="mono">aims at {AUTHOR.aims.id}</span> · {AUTHOR.aims.title}</div>
        </section>

        {/* 2 · seller */}
        <section className="ar-cell panel sl" aria-label="Seller">
          <span className="ar-arrow" aria-hidden><ChevronRight size={14} strokeWidth={2.6} /></span>
          <div className="ar-cell-head">
            <span className="ar-step"><Bot size={15} aria-hidden /><span className="label">2 · Seller</span></span>
            <span className="sl-where">WhatsApp</span>
          </div>
          <div className="ar-cell-title"><h3>Our agent sells on the local twin</h3></div>
          <div className="sl-turns">
            {TURNS.map((t, i) => (
              <div key={i} className={`sl-turn ${t.by}${t.flag ? ' flagged' : ''}${i > 0 && TURNS[i - 1].by === t.by ? ' cont' : ''}`} data-by={t.by}>
                <p>{t.text}</p>
                {t.twist && <span className="sl-twist"><Sparkles size={12} aria-hidden />twist</span>}
                {t.flag && <span className="sl-flag"><Flag size={13} aria-hidden />{t.flag}</span>}
              </div>
            ))}
          </div>
        </section>

        {/* 3 · judge */}
        <section className="ar-cell panel jd" aria-label="Judge">
          <span className="ar-arrow" aria-hidden><ChevronRight size={14} strokeWidth={2.6} /></span>
          <div className="ar-cell-head">
            <span className="ar-step"><Gavel size={15} aria-hidden /><span className="label">3 · Judge</span></span>
          </div>
          <div className="ar-cell-title"><h3>Code checks decide, a rubric scores</h3></div>
          <ul className="jd-rows">
            {CHECKS.map((c) => (
              <li key={c.label} className="jd-row" data-ok={c.ok ? '1' : '0'}>
                <span className="jd-ico">{c.ok ? <Check size={13} strokeWidth={3.2} aria-hidden /> : <X size={13} strokeWidth={3.2} aria-hidden />}</span>
                <span className="jd-label">{c.label}{c.note && <span className="jd-note mono">{c.note}</span>}</span>
              </li>
            ))}
          </ul>
          <div className="jd-rubric">
            <div className="jd-rubric-top"><span className="label">Rubric score</span><span className="mono jd-rubric-v"><span ref={rubricRef}>0.00</span><span className="faint"> / 1.00</span></span></div>
            <div className="jd-rubric-track"><span className="jd-rubric-fill" /></div>
          </div>
        </section>

        {/* long-run proof */}
        <section className="ar-cell panel cv" aria-label="Long run">
          <div className="ar-cell-head">
            <span className="ar-step"><TrendingDown size={15} aria-hidden /><span className="label">Long run</span></span>
          </div>
          <div className="cv-big"><span className="mono cv-from">{CURVE.from}%</span><span className="cv-arrow">→</span><span className="mono cv-to" ref={failRef}>{CURVE.from}%</span></div>
          <p className="cv-cap">failing offline conversations</p>
          <div className="cv-chart">
            <svg viewBox="0 0 300 120" preserveAspectRatio="none" aria-hidden>
              <line x1="0" y1="119" x2="300" y2="119" className="cv-axis" vectorEffect="non-scaling-stroke" />
              <path className="cv-area" d={`${CURVE_D} L${C1.x},120 L${C0.x},120 Z`} />
              <path className="cv-path" d={CURVE_D} vectorEffect="non-scaling-stroke" />
            </svg>
            <span className="cv-dot a" style={{ left: `${(C0.x / 300) * 100}%`, top: `${(C0.y / 120) * 100}%` }} />
            <span className="cv-dot b" style={{ left: `${(C1.x / 300) * 100}%`, top: `${(C1.y / 120) * 100}%` }} />
            <span className="cv-tag a mono">baseline · {Math.round(CURVE.baseline / 1000)}k</span>
            <span className="cv-tag b mono">round 1 · {CURVE.round1 / 1e6}M</span>
          </div>
          <p className="cv-foot"><span className="mono">{(CURVE.total / 1e6).toFixed(2)}M</span> twin conversations</p>
        </section>

        {/* 4 · lesson + 5 · gate */}
        <section className="ar-cell ls" aria-label="Lesson and gate">
          <article className="ls-card">
            <span className="ls-wait" aria-hidden>Waiting for the judge</span>
            <div className="ls-top">
              <span className="ar-step"><BookOpen size={15} aria-hidden /><span className="label">4 · Lesson written</span></span>
              <span className={`ls-stamp ${state === 'rejected' ? 'bad' : 'good'}`} aria-hidden={state === 'round'}>
                {state === 'rejected' ? <><X size={14} strokeWidth={3} aria-hidden />Rejected · overfit</> : <><Check size={14} strokeWidth={3} aria-hidden />Accepted</>}
              </span>
            </div>
            <div className="ls-line"><span className="ls-pill dont">Don’t</span><span className="ls-text-w"><span className="ls-text">{lesson.dont}</span></span></div>
            <div className="ls-line"><span className="ls-pill do">Do</span><span className="ls-text-w"><span className="ls-text">{lesson.do}</span></span></div>
            <div className="ls-meta"><span className="mono">from test {lesson.test}</span><span className="ls-meta-t"> · {lesson.testTitle}</span> · round {ROUND}</div>
          </article>

          <div className="gt">
            <div className="gt-head"><span className="label">5 · Gate</span><span className="gt-rule">a lesson enters only if held-out does not drop</span></div>
            <GateRow cls="train" name="Train" sub={`${GATE.train.n} scenarios`} before={GATE.train.before} after={after.train} delta={trainDelta} beforeRef={trainBeforeRef} afterRef={trainAfterRef} muted />
            <GateRow cls="held" name="Held-out" sub={`${GATE.held.n} never shown`} before={GATE.held.before} after={after.held} delta={heldDelta} beforeRef={heldBeforeRef} afterRef={heldAfterRef} />
            <div className="gt-curve">
              <svg viewBox="0 0 300 120" preserveAspectRatio="none" aria-hidden>
                <path className="cv-path" d={CURVE_D} vectorEffect="non-scaling-stroke" />
              </svg>
              <div className="gt-curve-t">
                <span className="mono"><span className="cv-from-s">{CURVE.from}%</span> → <span ref={failMiniRef} className="cv-to-s">{CURVE.from}%</span></span>
                <span className="faint">failing · {(CURVE.total / 1e6).toFixed(2)}M</span>
              </div>
            </div>
            <div className="gt-verdicts">
              <p className="gt-verdict wait">Running {GATE.held.n} held-out scenarios<span className="dots"><i /><i /><i /></span></p>
              {state !== 'round' && (
                <p className={`gt-verdict done ${state === 'accepted' ? 'good' : 'bad'}`}>
                  {state === 'accepted'
                    ? 'Held-out up: into the ledger'
                    : 'Held-out down: discarded'}
                </p>
              )}
            </div>
          </div>
        </section>

        {/* 6 · ledger */}
        <section className="ar-cell panel lg" aria-label="Lessons ledger">
          <span className="ar-arrow" aria-hidden><ChevronRight size={14} strokeWidth={2.6} /></span>
          <div className="ar-cell-head">
            <span className="ar-step"><BookOpen size={15} aria-hidden /><span className="label">Lessons ledger</span></span>
            <span className="lg-n"><span className="mono">3</span> lessons in use</span>
            {state === 'rejected' && <span className="lg-unchanged">unchanged</span>}
          </div>
          <ul className="lg-rows">
            {state === 'accepted' && <LedgerRow cls="new" kind="dont" text={LESSON_GOOD.short} test={LESSON_GOOD.test} delta="+0.02" />}
            {LEDGER.map((r, i) => <LedgerRow key={r.test} cls="" k={i} {...r} />)}
          </ul>
        </section>
      </div>
      {state === 'accepted' && (
        <div className="lg-flyer" aria-hidden><LedgerRowInner kind="dont" text={LESSON_GOOD.short} test={LESSON_GOOD.test} delta="+0.02" /></div>
      )}
    </div>
  );
}

function GateRow({ cls, name, sub, before, after, delta, beforeRef, afterRef, muted }: {
  cls: string; name: string; sub: string; before: number; after: number; delta: number;
  beforeRef: React.RefObject<HTMLSpanElement | null>; afterRef: React.RefObject<HTMLSpanElement | null>; muted?: boolean;
}) {
  const up = delta >= 0;
  return (
    <div className={`gt-row ${cls}`} data-up={up ? '1' : '0'}>
      <span className="gt-name">{name}<span className="gt-sub">{sub}</span></span>
      <span className="gt-track">
        <span className="gt-fill" />
        <span className="gt-mark" style={{ left: `${before * 100}%` }} />
      </span>
      <span className="gt-vals mono">
        <span ref={beforeRef}>0.00</span>
        <span className="gt-after"><span className="faint"> → </span><span ref={afterRef}>{before.toFixed(2)}</span></span>
      </span>
      <span className={`gt-delta mono ${muted ? 'muted' : up ? 'up' : 'down'}`}>{up ? '+' : '−'}{Math.abs(delta).toFixed(2)}</span>
    </div>
  );
}

function LedgerRow({ cls, k, ...r }: { cls: string; k?: number; kind: 'do' | 'dont'; text: string; test: string; delta: string }) {
  return <li className={`lg-row ${cls}`} data-k={k}><LedgerRowInner {...r} /></li>;
}

function LedgerRowInner({ kind, text, test, delta }: { kind: 'do' | 'dont'; text: string; test: string; delta: string }) {
  return (
    <>
      <span className="lg-top"><span className={`ls-pill ${kind}`}>{kind === 'do' ? 'Do' : 'Don’t'}</span><span className="mono lg-test">{test}</span><span className="mono lg-delta">held-out {delta}</span></span>
      <span className="lg-text">{text}</span>
    </>
  );
}
