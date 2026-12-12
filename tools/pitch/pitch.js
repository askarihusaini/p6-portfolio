// The pitch video: one script, one timeline, three ways to play it.
//
//   pitch.html             frame-by-frame, driven by render_pitch.js (window.renderAt)
//   pitch.html?play        plays in real time in a browser, to rehearse
//   pitch.html?record      plays in real time and records your microphone from t = 0,
//                          so the audio lines up with the video with no manual syncing
//
// A classic script, not a module, so it also runs from file:// (open the HTML directly).
// Every caption is one line of the script; edit LINES and re-render to change the words.

(function () {
  const LINES = [
    ['title', "Hi, I'm Askari, and this is Lantern:"],
    ['title', 'an AI teaching assistant that has read your entire course.'],
    ['queue', "It's the night before a deadline, and the office-hours queue is forty people long."],
    ['queue', "And a lot of students can't come at all. They have jobs, families, or another class."],
    ['forum', "So they post on Piazza, often asking a question that's already been answered."],
    ['forum', 'Staff answer it again, sometimes four times in one week.'],
    ['chatbot', "General chatbots don't solve this. They don't know your course,"],
    ['chatbot', "they can't tell you where an answer came from,"],
    ['chatbot', "and they'll happily write your graded homework."],
    ['blind', 'Meanwhile, the instructor only finds out where students got stuck when grading the exam.'],
    ['arch', 'Lantern lives inside Canvas. When an instructor turns it on,'],
    ['arch', "it reads that course's slides, homework, practice exams, Piazza history, and lecture transcripts,"],
    ['arch', 'and nothing else.'],
    ['ask', 'Students can ask it anything, at any hour.'],
    ['ask', 'Every answer cites its source: a slide, a Piazza thread, or the exact minute of a lecture.'],
    ['ask', "And on an open assignment, it gives hints, not code, because that's what the instructor set."],
    ['triage', 'On Piazza, it spots duplicate questions and drafts a reply,'],
    ['triage', 'but nothing is posted until a staff member approves it.'],
    ['digest', 'Every week, staff get a digest of where students are stuck,'],
    ['digest', 'early enough to fix it in the next lecture. It shows counts, never names.'],
    ['metrics', "We'd measure the return from the very first term:"],
    ['metrics', 'how fast students get answers, how often those answers are right, and how many staff hours it saves.'],
    ['calc', 'In a 400-student course, modest assumptions add up to about 140 staff hours a term,'],
    ['calc', 'spent on new questions instead of repeated ones.'],
    ['ab', 'And by comparing sections with and without Lantern,'],
    ['ab', "we learn whether it actually helps students learn. We'd publish that result either way."],
    ['business', 'The university pays per enrolled student, so everyone in the class gets the same help.'],
    ['business', 'We start with a three-course pilot, then a whole department, then any school that runs Canvas.'],
    ['close', "Help shouldn't depend on who can make it to office hours."],
    ['close', 'Lantern: a TA that has read the whole course.'],
  ];

  // Pace: about 150 words a minute, a breath between scenes.
  const WORDS_PER_SECOND = 2.5, LEAD = 1.5, GAP = 0.8, TAIL = 3.0;

  function buildTimeline() {
    const lines = [];
    let t = LEAD, prev = null;
    for (const [scene, text] of LINES) {
      if (prev && scene !== prev) t += GAP;
      const words = text.split(/\s+/).length;
      const dur = Math.max(1.8, 0.4 + words / WORDS_PER_SECOND);
      lines.push({ scene, text, start: +t.toFixed(2), end: +(t + dur).toFixed(2) });
      t += dur;
      prev = scene;
    }
    const duration = +(t + TAIL).toFixed(2);
    const scenes = [];
    for (const l of lines) {
      let s = scenes[scenes.length - 1];
      if (!s || s.id !== l.scene) scenes.push(s = { id: l.scene, lines: [] });
      s.lines.push(l);
    }
    scenes.forEach((s, i) => {
      s.start = i === 0 ? 0 : s.lines[0].start - GAP / 2;
      s.end = i === scenes.length - 1 ? duration : scenes[i + 1].lines[0].start - GAP / 2;
    });
    return { lines, scenes, duration };
  }

  const TL = buildTimeline();
  window.TIMELINE = TL;
  window.duration = TL.duration;

  const ease = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : 1 - Math.pow(1 - x, 3));

  // data-at="s+0.4" -> 0.4 s after the scene starts; "2+1.5" -> 1.5 s after the scene's line 2 starts.
  function atTime(spec, scene) {
    const [base, off] = spec.split('+');
    const t0 = base === 's' ? scene.start : scene.lines[Number(base)].start;
    return t0 + Number(off || 0);
  }

  const sceneEls = {};
  let animated = [];
  function prepare() {
    for (const el of document.querySelectorAll('.scene')) sceneEls[el.dataset.scene] = el;
    // Generated content: the office-hours queue.
    const q = document.getElementById('queue-dots');
    for (let i = 0; i < 40; i++) {
      const d = document.createElement('i');
      d.dataset.at = `0+${(0.4 + i * 0.075).toFixed(3)}`;
      d.dataset.fx = 'pop';
      q.appendChild(d);
    }
    for (const s of TL.scenes) {
      const root = sceneEls[s.id];
      for (const el of root.querySelectorAll('[data-at]')) {
        animated.push({ el, scene: s, at: atTime(el.dataset.at, s), fx: el.dataset.fx || 'up',
                        dur: Number(el.dataset.dur || 0.55), target: el.dataset.to });
      }
    }
  }

  function renderAt(t) {
    for (const s of TL.scenes) {
      const el = sceneEls[s.id];
      const k = Math.min(ease((t - s.start) / 0.45), 1 - ease((t - s.end + 0.35) / 0.4));
      el.style.opacity = Math.max(0, k);
      el.style.visibility = k > 0 ? 'visible' : 'hidden';
    }
    for (const a of animated) {
      const k = ease((t - a.at) / a.dur);
      if (a.fx === 'up') { a.el.style.opacity = k; a.el.style.transform = `translateY(${(1 - k) * 16}px)`; }
      else if (a.fx === 'fade') a.el.style.opacity = k;
      else if (a.fx === 'pop') { a.el.style.opacity = k; a.el.style.transform = `scale(${0.6 + 0.4 * k})`; }
      else if (a.fx === 'grow') a.el.style.width = `calc(${a.target} * ${k})`;
      else if (a.fx === 'count') a.el.textContent = Math.round(Number(a.target) * k).toLocaleString('en-US');
      else if (a.fx === 'glow') a.el.classList.toggle('lit', t >= a.at);
    }
    // Caption: the line being spoken.
    const cap = document.getElementById('cap');
    const line = TL.lines.find((l) => t >= l.start - 0.15 && t < l.end + 0.2);
    cap.textContent = line ? line.text : '';
    cap.style.opacity = line ? 1 : 0;
    // Teleprompter (only in ?play / ?record): what comes next.
    const next = TL.lines.find((l) => l.start > t);
    const tp = document.getElementById('prompter');
    if (tp) tp.textContent = next ? `next: ${next.text}` : '';
  }
  window.renderAt = renderAt;

  // ---------------------------------------------------------------- live modes
  function live(record) {
    const ui = document.getElementById('live-ui');
    ui.hidden = false;
    const tp = document.createElement('div');
    tp.id = 'prompter';
    document.body.appendChild(tp);
    const btn = document.getElementById('go');
    btn.textContent = record ? 'Allow microphone and start recording' : 'Play (rehearsal, nothing is recorded)';
    renderAt(0);
    btn.onclick = async () => {
      let rec = null, chunks = [];
      if (record) {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: true } });
        rec = new MediaRecorder(stream, { mimeType: 'audio/webm;codecs=opus' });
        rec.ondataavailable = (e) => chunks.push(e.data);
        rec.onstop = () => {
          stream.getTracks().forEach((tr) => tr.stop());
          const a = document.createElement('a');
          a.href = URL.createObjectURL(new Blob(chunks, { type: 'audio/webm' }));
          a.download = 'pitch-voice.webm';
          a.click();
          ui.hidden = false;
          btn.textContent = 'Saved pitch-voice.webm. Record again?';
        };
      }
      ui.hidden = true;
      const count = document.getElementById('count');
      for (const n of [3, 2, 1]) { count.textContent = n; await new Promise((r) => setTimeout(r, 1000)); }
      count.textContent = '';
      if (rec) rec.start();
      const t0 = performance.now();
      const tick = () => {
        const t = (performance.now() - t0) / 1000;
        renderAt(Math.min(t, TL.duration));
        if (t < TL.duration) requestAnimationFrame(tick);
        else if (rec) rec.stop();
        else { ui.hidden = false; btn.textContent = 'Play again'; }
      };
      requestAnimationFrame(tick);
    };
  }

  window.addEventListener('DOMContentLoaded', () => {
    prepare();
    const params = new URLSearchParams(location.search);
    if (params.has('record')) live(true);
    else if (params.has('play')) live(false);
    else renderAt(0);
    window.pitchReady = true;
  });
})();
