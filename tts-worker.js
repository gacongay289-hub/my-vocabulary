/* ==========================================================================
   MY VOCABULARY – tts-worker.js
   Makes audio files with Kokoro (kokoro-js), in the background (a Web Worker),
   so the page stays smooth while the voice model works.
   - The library comes from cdn.jsdelivr.net (a fixed version: it never changes by itself).
   - The voice model (92 MB) comes from huggingface.co the first time;
     after that the browser keeps it, so it is not downloaded again.
   Messages:
     page -> worker : { type: 'generate', id, text, voice, speed }
     worker -> page : { type: 'progress', percent }   while the model downloads
                      { type: 'ready' }               the model is loaded
                      { type: 'result', id, wav }      WAV file (ArrayBuffer)
                      { type: 'error', id, message }
   ========================================================================== */

const KOKORO_LIBRARY = 'https://cdn.jsdelivr.net/npm/kokoro-js@1.2.1/dist/kokoro.web.js';
const MODEL_ID = 'onnx-community/Kokoro-82M-v1.0-ONNX';
const MODEL_DTYPE = 'q8';               // the small (8-bit) model: 92 MB, good quality
const SILENCE_LEVEL = 0.01;             // quieter than this counts as silence
const KEEP_SILENCE_SECONDS = 0.08;      // a little silence kept before and after the word

let modelPromise = null;                // loaded once, then reused for every word
let jobs = Promise.resolve();           // one word at a time
const downloads = {};                   // file -> { loaded, total } (for the progress %)

// Tests may load a fake library from the same website: tts-worker.js?lib=/path/fake.js
function libraryUrl() {
  const testLibrary = new URL(self.location.href).searchParams.get('lib');
  if (testLibrary) {
    const url = new URL(testLibrary, self.location.href);
    if (url.origin === self.location.origin) {
      return url.href;
    }
  }
  return KOKORO_LIBRARY;
}

function reportProgress(info) {
  if (info.status !== 'progress' || !info.file || !info.total) return;
  downloads[info.file] = { loaded: info.loaded || 0, total: info.total };
  let loaded = 0;
  let total = 0;
  Object.values(downloads).forEach(file => {
    loaded = loaded + file.loaded;
    total = total + file.total;
  });
  self.postMessage({ type: 'progress', percent: Math.min(100, Math.round(100 * loaded / total)) });
}

function loadModel() {
  if (!modelPromise) {
    modelPromise = (async () => {
      let library;
      try {
        library = await import(libraryUrl());
      } catch (error) {
        throw new Error('LIBRARY: ' + (error && error.message ? error.message : error));
      }
      try {
        return await library.KokoroTTS.from_pretrained(MODEL_ID, {
          dtype: MODEL_DTYPE,
          device: 'wasm',                   // works on every computer (WebGPU is not everywhere yet)
          progress_callback: reportProgress
        });
      } catch (error) {
        throw new Error('MODEL: ' + (error && error.message ? error.message : error));
      }
    })();
    // Failed (e.g. no internet)? Forget it, so the next word tries again
    modelPromise.catch(() => {
      modelPromise = null;
    });
  }
  return modelPromise;
}

// Cut the silence at the start and the end (smaller files, the word starts at once)
function trimSilence(samples, sampleRate) {
  let first = 0;
  while (first < samples.length && Math.abs(samples[first]) < SILENCE_LEVEL) {
    first = first + 1;
  }
  let last = samples.length - 1;
  while (last > first && Math.abs(samples[last]) < SILENCE_LEVEL) {
    last = last - 1;
  }
  if (first >= samples.length) {
    return samples;                       // all silence: keep it as it is
  }
  const keep = Math.round(KEEP_SILENCE_SECONDS * sampleRate);
  return samples.subarray(Math.max(0, first - keep), Math.min(samples.length, last + 1 + keep));
}

// Float samples (-1 … 1) -> WAV file, 16-bit mono (plays on iPhone, Windows, Android)
function encodeWav(samples, sampleRate) {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  function writeText(offset, text) {
    for (let i = 0; i < text.length; i++) {
      view.setUint8(offset + i, text.charCodeAt(i));
    }
  }
  writeText(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  writeText(8, 'WAVE');
  writeText(12, 'fmt ');
  view.setUint32(16, 16, true);           // size of the format part
  view.setUint16(20, 1, true);            // 1 = PCM
  view.setUint16(22, 1, true);            // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);   // bytes per second
  view.setUint16(32, 2, true);            // bytes per sample
  view.setUint16(34, 16, true);           // bits per sample
  writeText(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const value = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, value < 0 ? value * 0x8000 : value * 0x7fff, true);
  }
  return buffer;
}

async function generate(message) {
  try {
    const tts = await loadModel();
    self.postMessage({ type: 'ready' });
    const audio = await tts.generate(message.text, { voice: message.voice, speed: message.speed });
    const samples = trimSilence(audio.audio, audio.sampling_rate);
    const wav = encodeWav(samples, audio.sampling_rate);
    self.postMessage({ type: 'result', id: message.id, wav: wav }, [wav]);
  } catch (error) {
    self.postMessage({ type: 'error', id: message.id, message: String(error && error.message ? error.message : error) });
  }
}

self.addEventListener('message', event => {
  const message = event.data;
  if (!message || message.type !== 'generate') return;
  jobs = jobs.then(() => generate(message));
});
