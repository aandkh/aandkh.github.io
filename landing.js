(() => {
  'use strict';
  const music = document.getElementById('music');
  const sound = document.getElementById('sound');
  const play = document.getElementById('play');
  const pause = document.getElementById('pause');
  function sync() {
    const playing = !music.paused && !music.ended;
    sound.dataset.playing = String(playing);
    sound.setAttribute('aria-label', playing ? 'Pause music' : 'Play music');
    sound.title = playing ? 'Pause music' : 'Play music';
    play.hidden = playing;
    pause.hidden = !playing;
  }
  async function start() {
    try { await music.play(); } catch (_) { /* browsers may require a gesture */ }
    sync();
  }
  sound.addEventListener('click', event => {
    event.stopPropagation();
    if (music.paused) start();
    else music.pause();
  });
  document.body.addEventListener('click', event => {
    if (event.target === document.body && music.paused) start();
  });
  music.addEventListener('play', sync);
  music.addEventListener('pause', sync);
  music.addEventListener('ended', sync);
  sync();
  start();
})();
