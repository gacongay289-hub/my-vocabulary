'use strict';

/* ==========================================================================
   MY VOCABULARY – app.js
   Offline first: everything is saved in this browser (IndexedDB) right away.
   When you are signed in, cloud.js copies the changes to Supabase and back,
   so your laptop and your phone show the same words.
   ========================================================================== */

/* ==========================================================================
   1. CONSTANTS
   ========================================================================== */

const DB_NAME = 'myVocabularyDB';
const DB_VERSION = 2;                // version 2 adds the "history" store (one row per day and device)

const PARTS_OF_SPEECH = [
  'noun', 'verb', 'adjective', 'adverb', 'phrasal verb', 'collocation',
  'phrase', 'idiom', 'preposition', 'conjunction', 'pronoun', 'other'
];

// Suggestions for the Topic field (it is free text – edit this list as you like)
const TOPIC_SUGGESTIONS = [
  'Environment', 'Energy', 'Education', 'Work', 'Health', 'Crime', 'Technology',
  'Government Spending', 'Transportation', 'City Life', 'Family & Children',
  'Languages', 'Animals', 'Media & Advertising', 'Food & Diet', 'SAP / IT'
];

const MODE_LABELS = {
  'en-vi': 'EN → VI',
  'vi-en': 'VI → EN',
  'listen-vi': '🎧 Listening'
};

const DEFAULT_SETTINGS = {
  studyMode: 'en-vi',     // 'en-vi' | 'vi-en' | 'listen-vi' | 'mixed'
  studyTopic: '',         // '' = all topics
  newPerDay: 10,          // max NEW words per day (all devices together)
  autoPlay: 'auto',       // 'auto' | 'question' | 'answer' | 'off'
  imageWhen: 'question',  // 'question' | 'answer'
  voiceName: '',          // '' = choose an English voice automatically
  voiceRate: 0.9,         // text-to-speech speed
  lastExport: ''          // date of the last backup, 'YYYY-MM-DD'
};

const OPTION_COUNT = 4;              // answer cards per question
const PRACTICE_SIZE = 10;            // words in one practice session
const FAST_ANSWER_SECONDS = 5;       // correct within 5 s  -> "easy"
const SLOW_ANSWER_SECONDS = 12;      // correct after 12 s  -> "hard"
const REPEAT_GAP = 3;                // a wrong word comes back after 3 other cards
const BACKUP_REMINDER_DAYS = 7;      // remind to export after 7 days
const BACKUP_REMINDER_MIN_WORDS = 10;
const IMAGE_MAX_SIZE = 600;          // px – images are shrunk to keep the database small
const RECORD_MAX_SECONDS = 8;        // recording stops automatically

/* ==========================================================================
   2. DATE HELPERS – always LOCAL dates as 'YYYY-MM-DD'
   (Do not use toISOString(): it is UTC, so before 7:00 AM in Vietnam it
    returns yesterday's date and breaks the streak.)
   ========================================================================== */

function formatDate(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return year + '-' + month + '-' + day;
}

function todayString() {
  return formatDate(new Date());
}

function parseDate(dateString) {
  const parts = dateString.split('-').map(Number);
  return new Date(parts[0], parts[1] - 1, parts[2]);    // local midnight
}

function addDays(dateString, days) {
  const date = parseDate(dateString);
  date.setDate(date.getDate() + days);
  return formatDate(date);
}

function daysBetween(fromDateString, toDateString) {
  const milliseconds = parseDate(toDateString) - parseDate(fromDateString);
  return Math.round(milliseconds / 86400000);
}

function describeInterval(days) {
  if (days <= 0) return 'today';
  if (days === 1) return 'tomorrow';
  if (days < 30) return 'in ' + days + ' days';
  if (days < 365) {
    const months = Math.round(days / 30);
    return 'in ' + months + (months === 1 ? ' month' : ' months');
  }
  return 'in ' + (days / 365).toFixed(1) + ' years';
}

/* ==========================================================================
   3. SMALL UTILITIES
   ========================================================================== */

function byId(id) {
  return document.getElementById(id);
}

// Escape user text before putting it into HTML ("<b>" is shown as text, not as HTML)
function escapeHtml(text) {
  if (text === undefined || text === null) return '';
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Compare text without caring about upper/lower case and extra spaces
function normalizeText(text) {
  return String(text || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

// Fisher–Yates shuffle (changes the array and returns it)
function shuffle(array) {
  for (let i = array.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const temp = array[i];
    array[i] = array[j];
    array[j] = temp;
  }
  return array;
}

function makeId() {
  if (window.crypto && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  // Fallback: a random UUID v4 (the database expects the UUID format)
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, character => {
    const random = Math.floor(Math.random() * 16);
    const value = character === 'x' ? random : (random % 4) + 8;
    return value.toString(16);
  });
}

// File name extension for a file type, e.g. 'audio/mpeg' -> 'mp3'
function fileExtension(mimeType, fallback) {
  const type = String(mimeType || '').split(';')[0].toLowerCase();
  const known = {
    'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif',
    'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/aac': 'aac',
    'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/wave': 'wav'
  };
  return known[type] || fallback;
}

let toastTimer = null;
function showToast(message) {
  const toast = byId('toast');
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 2800);
}

// Blob (image/audio) -> "data:...;base64,..." text – used for the backup file
function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

// "data:...;base64,..." text -> Blob – used when importing a backup file
function dataUrlToBlob(dataUrl) {
  const commaIndex = dataUrl.indexOf(',');
  const header = dataUrl.slice(5, commaIndex);              // e.g. "image/jpeg;base64"
  const mimeType = header.replace(/;base64$/, '');
  const binary = atob(dataUrl.slice(commaIndex + 1));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType });
}

/* ==========================================================================
   4. LOCAL DATABASE – IndexedDB (built into every browser)
   Three "tables" (object stores):
     words   : one record per word (text + image/audio Blobs + review data)
     history : cards studied, one record per day and device
     meta    : settings, login session, sync bookmarks…
   ========================================================================== */

let database = null;     // the open IndexedDB connection

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    // Runs the first time, or when DB_VERSION goes up: create the missing stores
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('words')) {
        db.createObjectStore('words', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('meta')) {
        db.createObjectStore('meta', { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains('history')) {
        db.createObjectStore('history', { keyPath: 'key' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('close the other tabs of this app, then reload'));
  });
}

// Run work inside one transaction; resolves when the data is really saved
function runTransaction(storeName, mode, work) {
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(storeName, mode);
    const store = transaction.objectStore(storeName);
    const request = work(store);               // a request (get/getAll/put) or nothing
    transaction.oncomplete = () => resolve(request ? request.result : undefined);
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

const vocabDb = {
  getAllWords() {
    return runTransaction('words', 'readonly', store => store.getAll());
  },
  saveWord(word) {
    return runTransaction('words', 'readwrite', store => store.put(word));
  },
  saveManyWords(words) {
    if (words.length === 0) return Promise.resolve();
    return runTransaction('words', 'readwrite', store => {
      words.forEach(word => store.put(word));
    });
  },
  deleteManyWords(ids) {
    if (ids.length === 0) return Promise.resolve();
    return runTransaction('words', 'readwrite', store => {
      ids.forEach(id => store.delete(id));
    });
  },
  getAllHistoryRows() {
    return runTransaction('history', 'readonly', store => store.getAll());
  },
  saveHistoryRows(rows) {
    if (rows.length === 0) return Promise.resolve();
    return runTransaction('history', 'readwrite', store => {
      rows.forEach(row => store.put(row));
    });
  },
  async getMeta(key) {
    const row = await runTransaction('meta', 'readonly', store => store.get(key));
    return row ? row.value : undefined;
  },
  saveMeta(key, value) {
    return runTransaction('meta', 'readwrite', store => store.put({ key: key, value: value }));
  },
  deleteMeta(key) {
    return runTransaction('meta', 'readwrite', store => store.delete(key));
  }
};

/* ==========================================================================
   5. APP STATE
   Word record:
   {
     id, english, vietnamese, pos, topic, example,
     image: Blob | null, imagePath: '' (file path in the cloud),
     audio: Blob | null, audioPath: '',
     createdAt: timestamp,
     // spaced repetition data (SM-2)
     reps, ease, interval, due: 'YYYY-MM-DD', lapses, lastReview ('' = NEW word),
     // sync
     deleted: false,   // true = deleted, kept as a marker until the cloud knows
     updatedAt: ms,    // time of the last change: the newest change wins
     dirty: true       // true = changed here and not uploaded yet
   }
   ========================================================================== */

const app = {
  words: [],          // active words
  tombstones: [],     // deleted words the cloud has not heard about yet
  settings: Object.assign({}, DEFAULT_SETTINGS),
  historyRows: {},    // 'YYYY-MM-DD|deviceId' -> { key, day, deviceId, reviews, correct, newWords, updatedAt, dirty }
  history: {},        // totals of all devices: { 'YYYY-MM-DD': { reviews, correct, newWords } }
  deviceId: '',       // random id of this browser
  mediaDeletes: [],   // cloud files to delete at the next sync
  session: null,      // the current study session (see startSession)
  form: { editingId: null, imageBlob: null, audioBlob: null, imageChanged: false, audioChanged: false },
  voices: []          // English text-to-speech voices
};

// Fill in missing fields (for imported data and records from version 1)
function normalizeWordRecord(raw) {
  const createdAt = Number(raw.createdAt) || Date.now();
  return {
    id: raw.id || makeId(),
    english: String(raw.english || '').trim(),
    vietnamese: String(raw.vietnamese || '').trim(),
    pos: raw.pos || 'other',
    topic: String(raw.topic || '').trim(),
    example: String(raw.example || '').trim(),
    image: raw.image || null,
    imagePath: String(raw.imagePath || ''),
    audio: raw.audio || null,
    audioPath: String(raw.audioPath || ''),
    createdAt: createdAt,
    reps: Number(raw.reps) || 0,
    ease: Number(raw.ease) || 2.5,
    interval: Number(raw.interval) || 0,
    due: raw.due || todayString(),
    lapses: Number(raw.lapses) || 0,
    lastReview: raw.lastReview || '',
    deleted: Boolean(raw.deleted),
    updatedAt: Number(raw.updatedAt) || createdAt,
    dirty: raw.dirty === undefined ? true : Boolean(raw.dirty)
  };
}

function isNewWord(word) {
  return !word.lastReview;
}

// Call after every change of a word or history row: newer time + "needs upload"
function markChanged(record) {
  record.updatedAt = Math.max(Date.now(), (record.updatedAt || 0) + 1);
  record.dirty = true;
}

// Remember a cloud file that must be deleted at the next sync
function queueMediaDelete(path) {
  if (!path || app.mediaDeletes.includes(path)) return Promise.resolve();
  app.mediaDeletes.push(path);
  return vocabDb.saveMeta('mediaDeletes', app.mediaDeletes);
}

async function loadDeviceId() {
  let deviceId = await vocabDb.getMeta('deviceId');
  if (!deviceId) {
    deviceId = makeId();
    await vocabDb.saveMeta('deviceId', deviceId);
  }
  return deviceId;
}

/* ==========================================================================
   6. SPACED REPETITION – SM-2 algorithm
   Remembered -> next review after 1 day, 6 days, then interval × ease ...
   Forgot     -> back to 1 day, and ease goes down (the word comes more often)
   ========================================================================== */

// Turn a multiple-choice answer into an SM-2 quality score (0–5)
function answerQuality(isCorrect, secondsTaken) {
  if (!isCorrect) return 1;                                // forgot
  if (secondsTaken <= FAST_ANSWER_SECONDS) return 5;       // easy
  if (secondsTaken >= SLOW_ANSWER_SECONDS) return 3;       // hard
  return 4;                                                // good
}

function applySm2(word, quality) {
  const wasNew = isNewWord(word);

  if (quality >= 3) {
    if (word.reps === 0) {
      word.interval = 1;
    } else if (word.reps === 1) {
      word.interval = 6;
    } else {
      word.interval = Math.round(word.interval * word.ease);
    }
    word.reps = word.reps + 1;
  } else {
    word.reps = 0;
    word.interval = 1;
    if (!wasNew) {
      word.lapses = word.lapses + 1;
    }
  }

  // Ease update – skipped for a brand-new word (the first answer is often a guess)
  if (!wasNew) {
    const penalty = 5 - quality;
    word.ease = word.ease + (0.1 - penalty * (0.08 + penalty * 0.02));
    word.ease = Math.max(1.3, Math.round(word.ease * 100) / 100);
  }

  word.lastReview = todayString();
  word.due = addDays(word.lastReview, word.interval);
}

/* ==========================================================================
   7. HISTORY & STREAK
   Each device counts its own cards per day (one row per day and device),
   so two devices never overwrite each other. The day total is the sum.
   A day counts for the streak when you answered at least 1 card that day.
   ========================================================================== */

function historyKey(day, deviceId) {
  return day + '|' + deviceId;
}

function rebuildHistoryTotals() {
  const totals = {};
  Object.values(app.historyRows).forEach(row => {
    if (!totals[row.day]) {
      totals[row.day] = { reviews: 0, correct: 0, newWords: 0 };
    }
    const total = totals[row.day];
    total.reviews = total.reviews + row.reviews;
    total.correct = total.correct + row.correct;
    total.newWords = total.newWords + row.newWords;
  });
  app.history = totals;
}

async function recordAnswer(isCorrect, countAsNewWord) {
  const today = todayString();
  const key = historyKey(today, app.deviceId);
  if (!app.historyRows[key]) {
    app.historyRows[key] = {
      key: key, day: today, deviceId: app.deviceId,
      reviews: 0, correct: 0, newWords: 0, updatedAt: 0, dirty: true
    };
  }
  const row = app.historyRows[key];
  row.reviews = row.reviews + 1;
  if (isCorrect) {
    row.correct = row.correct + 1;
  }
  if (countAsNewWord) {
    row.newWords = row.newWords + 1;
  }
  markChanged(row);
  rebuildHistoryTotals();
  await vocabDb.saveHistoryRows([row]);
}

// Version 1 kept the history as { day: stats } in "meta": move it into rows of this device
async function migrateOldHistory() {
  const oldHistory = await vocabDb.getMeta('history');
  if (!oldHistory) return;
  const rows = Object.entries(oldHistory).map(([day, stats]) => {
    const row = {
      key: historyKey(day, app.deviceId), day: day, deviceId: app.deviceId,
      reviews: Number(stats.reviews) || 0, correct: Number(stats.correct) || 0,
      newWords: Number(stats.newWords) || 0, updatedAt: 0, dirty: true
    };
    markChanged(row);
    app.historyRows[row.key] = row;
    return row;
  });
  await vocabDb.saveHistoryRows(rows);
  await vocabDb.deleteMeta('history');
}

function studiedOn(dateString) {
  const day = app.history[dateString];
  return Boolean(day && day.reviews > 0);
}

// Days in a row up to today. If you have not studied yet today,
// yesterday's streak is still alive (you still have time today).
function currentStreak() {
  let day = todayString();
  if (!studiedOn(day)) {
    day = addDays(day, -1);
  }
  let streak = 0;
  while (studiedOn(day)) {
    streak = streak + 1;
    day = addDays(day, -1);
  }
  return streak;
}

function bestStreak() {
  const studiedDays = Object.keys(app.history).filter(studiedOn).sort();
  let best = 0;
  let running = 0;
  let previousDay = null;
  studiedDays.forEach(day => {
    if (previousDay && daysBetween(previousDay, day) === 1) {
      running = running + 1;
    } else {
      running = 1;
    }
    best = Math.max(best, running);
    previousDay = day;
  });
  return best;
}

function renderStreakBadge() {
  const badge = byId('streakBadge');
  const streak = currentStreak();
  const doneToday = studiedOn(todayString());
  badge.textContent = '🔥 ' + streak;
  badge.classList.toggle('pending', !doneToday);
  badge.title = doneToday ? streak + '-day streak – done for today!' : 'Study today to keep your streak';
}

/* ==========================================================================
   8. AUDIO – your audio file, or the browser voice (text-to-speech)
   Browsers (especially iPhone) only allow sound right after a tap/click.
   Every play() below runs directly inside the tap on "Start", an answer
   card or "Next", so the audio is allowed to play.
   ========================================================================== */

let currentAudio = null;
let currentAudioUrl = null;

function stopAudio() {
  if (currentAudio) {
    currentAudio.pause();
    currentAudio = null;
  }
  if (currentAudioUrl) {
    URL.revokeObjectURL(currentAudioUrl);
    currentAudioUrl = null;
  }
  if ('speechSynthesis' in window && (speechSynthesis.speaking || speechSynthesis.pending)) {
    speechSynthesis.cancel();
  }
}

// Play an audio Blob. If it cannot play, read the fallback text aloud instead.
function playAudioBlob(blob, fallbackText) {
  stopAudio();
  currentAudioUrl = URL.createObjectURL(blob);
  currentAudio = new Audio(currentAudioUrl);
  currentAudio.play().catch(error => {
    console.warn('Cannot play the audio file, using the voice instead:', error);
    if (fallbackText) {
      speakText(fallbackText);
    }
  });
}

function playWordAudio(word) {
  if (word.audio) {
    playAudioBlob(word.audio, word.english);
  } else {
    // No audio file on this device (yet): the browser voice reads the word
    speakText(word.english);
  }
}

function speakText(text) {
  if (!('speechSynthesis' in window)) {
    showToast('Text-to-speech is not available in this browser');
    return;
  }
  stopAudio();
  const utterance = new SpeechSynthesisUtterance(text);
  const voice = getSelectedVoice();
  if (voice) {
    utterance.voice = voice;
    utterance.lang = voice.lang;
  } else {
    utterance.lang = 'en-US';
  }
  utterance.rate = Number(app.settings.voiceRate) || 0.9;
  speechSynthesis.speak(utterance);
}

function loadVoices() {
  if (!('speechSynthesis' in window)) return;
  app.voices = speechSynthesis.getVoices().filter(voice => /^en/i.test(voice.lang));
  renderVoiceOptions();
}

function getSelectedVoice() {
  if (app.voices.length === 0) return null;
  const savedVoice = app.voices.find(voice => voice.name === app.settings.voiceName);
  if (savedVoice) return savedVoice;
  const usOrUkVoice = app.voices.find(voice => voice.lang === 'en-US' || voice.lang === 'en-GB');
  return usOrUkVoice || app.voices[0];
}

// ---- Record your own pronunciation with the microphone ----
let mediaRecorder = null;
let recordTimer = null;

// Prefer MP4/AAC: it plays on both iPhone and Windows
function pickRecordingType() {
  const candidates = ['audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/webm;codecs=opus', 'audio/webm'];
  if (!window.MediaRecorder || typeof MediaRecorder.isTypeSupported !== 'function') return '';
  for (const type of candidates) {
    if (MediaRecorder.isTypeSupported(type)) return type;
  }
  return '';
}

async function toggleRecording() {
  // Second click = stop
  if (mediaRecorder && mediaRecorder.state === 'recording') {
    mediaRecorder.stop();
    return;
  }
  if (!navigator.mediaDevices || !window.MediaRecorder) {
    showToast('Recording is not supported here – upload an audio file instead');
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const recordingType = pickRecordingType();
    const recorder = recordingType ? new MediaRecorder(stream, { mimeType: recordingType }) : new MediaRecorder(stream);
    const chunks = [];
    recorder.ondataavailable = event => {
      if (event.data.size > 0) {
        chunks.push(event.data);
      }
    };
    recorder.onstop = () => {
      clearTimeout(recordTimer);
      stream.getTracks().forEach(track => track.stop());     // turn the microphone off
      app.form.audioBlob = new Blob(chunks, { type: (recorder.mimeType || 'audio/webm').split(';')[0] });
      app.form.audioChanged = true;
      setRecordButton(false);
      updateAudioStatus();
      showToast('Recording saved – press ▶ Play to check it');
    };
    mediaRecorder = recorder;
    recorder.start();
    setRecordButton(true);
    recordTimer = setTimeout(() => {
      if (recorder.state === 'recording') {
        recorder.stop();
      }
    }, RECORD_MAX_SECONDS * 1000);
  } catch (error) {
    showToast('Microphone not available: ' + error.message);
  }
}

function setRecordButton(isRecording) {
  const button = byId('btnRecord');
  button.textContent = isRecording ? '⏹ Stop' : '🎙 Record';
  button.classList.toggle('recording', isRecording);
}

/* ==========================================================================
   9. IMAGES – shrink to max 600 px JPEG (~50–100 KB) so storage stays small
   ========================================================================== */

async function resizeImage(file) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, IMAGE_MAX_SIZE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);

  const context = canvas.getContext('2d');
  context.fillStyle = '#ffffff';                       // white background for transparent PNG
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();

  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => {
      if (blob) {
        resolve(blob);
      } else {
        reject(new Error('cannot convert the image'));
      }
    }, 'image/jpeg', 0.85);
  });
}

// Show an image Blob in an <img> (or hide it). Old object URLs are freed.
const shownImages = {};    // img id -> { blob, url }

function showImageBlob(imgId, blob) {
  const img = byId(imgId);
  const shown = shownImages[imgId];
  if (shown && shown.blob === blob) return;            // already showing this image
  if (shown) {
    URL.revokeObjectURL(shown.url);
    delete shownImages[imgId];
  }
  if (blob) {
    const url = URL.createObjectURL(blob);
    shownImages[imgId] = { blob: blob, url: url };
    img.src = url;
    img.classList.remove('hidden');
  } else {
    img.removeAttribute('src');
    img.classList.add('hidden');
  }
}

/* ==========================================================================
   10. NAVIGATION
   ========================================================================== */

function showView(viewName) {
  // Leaving a study session: progress is already saved after every answer
  if (app.session && viewName !== 'study') {
    app.session = null;
    stopAudio();
  }
  document.querySelectorAll('.view').forEach(view => {
    view.classList.toggle('active', view.id === 'view-' + viewName);
  });
  document.querySelectorAll('.tab').forEach(tab => {
    tab.classList.toggle('active', tab.dataset.view === viewName);
  });
  document.body.classList.toggle('studying', viewName === 'study');   // phone: hide the tab bar while studying

  if (viewName === 'learn') renderDashboard();
  if (viewName === 'add') renderTopicSuggestions();
  if (viewName === 'list') renderWordList();
  if (viewName === 'settings') renderSettings();
  window.scrollTo(0, 0);
}

function isViewActive(viewName) {
  const view = byId('view-' + viewName);
  return Boolean(view && view.classList.contains('active'));
}

// Re-draw the page you are looking at (after new data arrived from the cloud)
function refreshCurrentView() {
  renderStreakBadge();
  if (isViewActive('learn')) renderDashboard();
  if (isViewActive('list')) renderWordList();
  if (isViewActive('settings')) renderSettings();
}

/* ==========================================================================
   11. LEARN DASHBOARD
   ========================================================================== */

function matchesTopic(word, topicKey) {
  return !topicKey || normalizeText(word.topic) === topicKey;
}

function getDueWords(topicKey) {
  const today = todayString();
  return app.words.filter(word => !isNewWord(word) && word.due <= today && matchesTopic(word, topicKey));
}

function getNewWords(topicKey) {
  return app.words
    .filter(word => isNewWord(word) && matchesTopic(word, topicKey))
    .sort((a, b) => a.createdAt - b.createdAt);           // oldest added first
}

function newWordsLeftToday() {
  const todayStats = app.history[todayString()];
  const introducedToday = todayStats ? todayStats.newWords : 0;
  return Math.max(0, Number(app.settings.newPerDay) - introducedToday);
}

// Unique topics of your words: [ [key, display name], ... ]
function getTopics() {
  const topics = new Map();
  app.words.forEach(word => {
    const key = normalizeText(word.topic);
    if (key && !topics.has(key)) {
      topics.set(key, word.topic);
    }
  });
  return Array.from(topics.entries()).sort((a, b) => a[1].localeCompare(b[1]));
}

function fillTopicSelect(select, selectedKey, allLabel) {
  let html = '<option value="">' + allLabel + '</option>';
  getTopics().forEach(([key, name]) => {
    html += '<option value="' + escapeHtml(key) + '">' + escapeHtml(name) + '</option>';
  });
  select.innerHTML = html;
  select.value = selectedKey || '';
  if (select.value !== (selectedKey || '')) {
    select.value = '';                                    // that topic no longer exists
  }
}

function renderDashboard() {
  // Topic filter
  fillTopicSelect(byId('studyTopic'), app.settings.studyTopic, 'All topics');
  app.settings.studyTopic = byId('studyTopic').value;
  const topicKey = app.settings.studyTopic;

  // Question format
  document.querySelectorAll('input[name="studyMode"]').forEach(radio => {
    radio.checked = (radio.value === app.settings.studyMode);
  });

  // Numbers
  const dueCount = getDueWords(topicKey).length;
  const waitingNewCount = getNewWords(topicKey).length;
  const newCount = Math.min(waitingNewCount, newWordsLeftToday());
  byId('statDue').textContent = dueCount;
  byId('statNew').textContent = newCount;
  byId('statTotal').textContent = app.words.length;
  byId('statStreak').textContent = currentStreak();
  renderStreakBadge();

  // Start buttons
  const enoughWords = app.words.length >= OPTION_COUNT;
  const cardCount = dueCount + newCount;
  const startButton = byId('btnStart');
  startButton.disabled = !enoughWords || cardCount === 0;
  startButton.textContent = cardCount > 0 ? '▶ Start learning (' + cardCount + ')' : '✓ Done for today';
  byId('btnPractice').disabled = !enoughWords;

  let hint;
  if (!enoughWords) {
    hint = 'Add at least ' + OPTION_COUNT + ' words to start (you have ' + app.words.length + ').';
  } else if (cardCount === 0) {
    hint = '🎉 Nothing due. Come back tomorrow, or practice (practice does not change review dates).';
  } else {
    hint = dueCount + ' review(s) + ' + newCount + ' new word(s).';
  }
  if (waitingNewCount > newCount) {
    hint += ' ' + (waitingNewCount - newCount) + ' more new word(s) are waiting (limit: '
          + app.settings.newPerDay + ' per day – you can change it in Settings).';
  }
  byId('startHint').textContent = hint;

  renderHeatmap();
  renderCloudBanner();
  renderBackupBanner();
}

function renderHeatmap() {
  const today = parseDate(todayString());
  const mondayOffset = (today.getDay() + 6) % 7;             // Monday = 0 ... Sunday = 6
  const firstDay = new Date(today);
  firstDay.setDate(today.getDate() - mondayOffset - 7 * 11); // the Monday 11 weeks ago

  let html = '';
  for (let i = 0; i < 7 * 12; i++) {
    const date = new Date(firstDay);
    date.setDate(firstDay.getDate() + i);
    const dateString = formatDate(date);
    const stats = app.history[dateString];
    const reviews = stats ? stats.reviews : 0;

    let level = 0;
    if (reviews >= 1) level = 1;
    if (reviews >= 10) level = 2;
    if (reviews >= 25) level = 3;
    if (reviews >= 50) level = 4;
    const futureClass = date > today ? ' future' : '';

    html += '<div class="cell level-' + level + futureClass + '" title="' + dateString + ': ' + reviews + ' cards"></div>';
  }
  byId('heatmap').innerHTML = html;

  const todayStats = app.history[todayString()];
  let todayText = 'Today: not studied yet.';
  if (todayStats) {
    todayText = 'Today: ' + todayStats.reviews + ' cards (' + todayStats.correct + ' correct).';
  }
  byId('streakInfo').textContent = todayText + ' Best streak: ' + bestStreak() + ' day(s).';
}

function daysSinceLastBackup() {
  if (!app.settings.lastExport) return null;
  return daysBetween(app.settings.lastExport, todayString());
}

function renderBackupBanner() {
  const days = daysSinceLastBackup();
  const needsBackup = app.words.length >= BACKUP_REMINDER_MIN_WORDS
                      && (days === null || days >= BACKUP_REMINDER_DAYS);
  byId('backupBanner').classList.toggle('hidden', !needsBackup);
  if (!needsBackup) return;
  if (days === null) {
    byId('backupBannerText').textContent = '💾 No backup file yet. Export one now and then, just in case.';
  } else {
    byId('backupBannerText').textContent = '💾 Your last backup was ' + days + ' days ago.';
  }
}

/* ==========================================================================
   12. STUDY SESSION – flashcard + 4 answer cards
   session = {
     queue: [ { word, mode, isRepeat } ],   cards still to show
     total: words in this session,
     answered / correct: first-try results,
     isPractice: true = practice (review dates are not changed),
     current: { item, options, startTime, answered, wasNew }
   }
   ========================================================================== */

// The formats one word goes through in this session
function pickModes() {
  const setting = app.settings.studyMode;
  if (setting === 'all3') {
    return ALL_FORMATS.slice();
  }
  if (setting === 'mixed') {
    return [ALL_FORMATS[Math.floor(Math.random() * ALL_FORMATS.length)]];
  }
  if (MODE_LABELS[setting]) {
    return [setting];                                   // one fixed format
  }
  return ALL_FORMATS.slice();                           // unknown value (old backup): use the default
}

// Set the next review date ONCE per word, with its WORST format:
// one mistake in any format = not learned yet -> it comes back tomorrow
function scheduleWord(word, result) {
  if (result.scheduled || result.qualities.length === 0) return false;
  const worstQuality = Math.min.apply(null, result.qualities);
  applySm2(word, worstQuality);
  markChanged(word);
  result.scheduled = true;
  return true;
}

function startSession(isPractice) {
  if (app.words.length < OPTION_COUNT) {
    showToast('Add at least ' + OPTION_COUNT + ' words first');
    return;
  }
  const topicKey = app.settings.studyTopic;
  let words;
  if (isPractice) {
    const pool = app.words.filter(word => matchesTopic(word, topicKey));
    words = shuffle(pool.slice()).slice(0, PRACTICE_SIZE);
  } else {
    const dueWords = getDueWords(topicKey);
    const newWords = getNewWords(topicKey).slice(0, newWordsLeftToday());
    words = shuffle(dueWords.concat(newWords));
  }
  if (words.length === 0) {
    showToast('Nothing to study for this topic');
    return;
  }

  app.session = {
    queue: words.map(word => ({ word: word, mode: pickMode(), isRepeat: false })),
    total: words.length,
    answered: 0,
    correct: 0,
    isPractice: isPractice,
    current: null
  };
  showView('study');
  showNextCard();
}

// Build the answer cards: 1 correct + 3 wrong.
// Wrong answers with the same part of speech are chosen first (harder to guess).
function buildOptions(word, mode) {
  const answerField = (mode === 'vi-en') ? 'english' : 'vietnamese';
  const questionField = (mode === 'vi-en') ? 'vietnamese' : 'english';
  const questionText = normalizeText(word[questionField]);
  const options = [{ text: word[answerField], isCorrect: true, word: word }];
  const usedTexts = new Set([normalizeText(word[answerField])]);

  // Skip words with the same question text: "reduce" and "decrease" are both "giảm",
  // so in VI → EN both would be correct answers
  const otherWords = app.words.filter(other =>
    other.id !== word.id && normalizeText(other[questionField]) !== questionText);
  const samePos = shuffle(otherWords.filter(other => other.pos === word.pos));
  const differentPos = shuffle(otherWords.filter(other => other.pos !== word.pos));
  const candidates = samePos.concat(differentPos);

  for (const candidate of candidates) {
    if (options.length >= OPTION_COUNT) break;
    const key = normalizeText(candidate[answerField]);
    if (usedTexts.has(key)) continue;                    // skip the same meaning twice
    usedTexts.add(key);
    options.push({ text: candidate[answerField], isCorrect: false, word: candidate });
  }
  return shuffle(options);
}

// In VI → EN the English audio gives the answer away, so it waits until you answer
// (unless you chose "Always when the card appears" in Settings).
function canHearBeforeAnswer(mode) {
  return mode !== 'vi-en' || app.settings.autoPlay === 'question';
}

// moment = 'question' (card appears) or 'answer' (after you choose)
function shouldPlayAudio(moment, mode) {
  const setting = app.settings.autoPlay;
  if (mode === 'listen-vi') return moment === 'question';    // listening always plays first
  if (setting === 'off') return false;
  if (setting === 'question') return moment === 'question';
  if (setting === 'answer') return moment === 'answer';
  // 'auto'
  if (mode === 'vi-en') return moment === 'answer';
  return moment === 'question';
}

function showNextCard() {
  const session = app.session;
  if (!session) return;
  if (session.queue.length === 0) {
    finishSession();
    return;
  }

  const item = session.queue.shift();
  session.current = {
    item: item,
    options: buildOptions(item.word, item.mode),
    startTime: Date.now(),
    answered: false,
    wasNew: isNewWord(item.word)
  };

  // Restart the "card appears" animation
  const card = byId('flashcard');
  card.classList.remove('card-in');
  void card.offsetWidth;                  // force the browser to notice the change
  card.classList.add('card-in');

  renderCardFace();
  renderOptions();
  renderProgress();
  byId('feedback').classList.add('hidden');
  byId('btnNext').classList.add('hidden');
  window.scrollTo(0, 0);                  // phone: start each card at the top

  if (shouldPlayAudio('question', item.mode)) {
    playWordAudio(item.word);
  } else {
    stopAudio();
  }

  // New device: image/audio may still be in the cloud. Get them for this card and the next ones.
  fetchMediaForCard(item.word);
  session.queue.slice(0, MEDIA_PREFETCH_COUNT).forEach(next => ensureMedia(next.word));
}

function fetchMediaForCard(word) {
  if (!needsMedia(word)) return;
  ensureMedia(word).then(changed => {
    const current = app.session && app.session.current;
    if (changed && current && current.item.word === word) {
      renderCardFace();                  // show the image as soon as it arrives
    }
  });
}

function renderCardFace() {
  const current = app.session.current;
  const word = current.item.word;
  const mode = current.item.mode;
  const revealed = current.answered;

  // Tags at the top of the card
  let tags = '<span class="tag">' + MODE_LABELS[mode] + '</span>';
  if (current.item.isRepeat) {
    tags += '<span class="tag again">Again</span>';
  } else if (current.wasNew && !app.session.isPractice) {
    tags += '<span class="tag new">New word</span>';
  }
  if (word.pos) {
    tags += '<span class="tag">' + escapeHtml(word.pos) + '</span>';
  }
  if (word.topic) {
    tags += '<span class="tag">' + escapeHtml(word.topic) + '</span>';
  }
  byId('cardTags').innerHTML = tags;

  // Image: a hint on the question, or only after answering (Settings)
  const showImage = Boolean(word.image) && (revealed || app.settings.imageWhen === 'question');
  showImageBlob('cardImage', showImage ? word.image : null);

  // Main text of the card
  const prompt = byId('cardPrompt');
  prompt.className = 'card-prompt';
  if (mode === 'vi-en') {
    prompt.textContent = word.vietnamese;
    prompt.classList.add('vietnamese');
  } else if (mode === 'listen-vi' && !revealed) {
    prompt.textContent = '🎧 Listen and choose the meaning';
    prompt.classList.add('listen');
  } else {
    prompt.textContent = word.english;          // EN → VI, or Listening after answering
  }

  // 🔊 button
  byId('btnReplay').classList.toggle('hidden', !revealed && !canHearBeforeAnswer(mode));
}

function renderOptions() {
  const options = app.session.current.options;
  byId('options').innerHTML = options.map((option, index) => `
    <button class="option" data-index="${index}">
      <span class="option-number">${index + 1}</span>
      <span class="option-text">${escapeHtml(option.text)}</span>
    </button>`).join('');
}

function renderProgress() {
  const session = app.session;
  const percent = Math.round(100 * session.answered / session.total);
  byId('progressBar').style.width = percent + '%';
  const repeatCount = session.queue.filter(item => item.isRepeat).length;
  let text = session.answered + ' / ' + session.total;
  if (repeatCount > 0) {
    text += ' · ' + repeatCount + ' to repeat';
  }
  byId('progressText').textContent = text;
}

async function chooseOption(index) {
  const session = app.session;
  if (!session || !session.current || session.current.answered) return;
  const current = session.current;
  const chosen = current.options[index];
  if (!chosen) return;                         // e.g. key "4" when there are only 3 cards

  current.answered = true;
  const word = current.item.word;
  const mode = current.item.mode;
  const isCorrect = chosen.isCorrect;
  const secondsTaken = (Date.now() - current.startTime) / 1000;
  const isFirstTry = !current.item.isRepeat;

  // 1. Colour the answer cards
  document.querySelectorAll('#options .option').forEach((button, i) => {
    button.disabled = true;
    if (current.options[i].isCorrect) {
      button.classList.add('correct');
    } else if (i === index) {
      button.classList.add('wrong');
    }
  });

  // 2. Update the review schedule – only the FIRST try of a word in a session counts
  let scheduleText = '';
  if (isFirstTry) {
    session.answered = session.answered + 1;
    if (isCorrect) {
      session.correct = session.correct + 1;
    }
    if (session.isPractice) {
      scheduleText = 'Practice – review date not changed';
    } else {
      applySm2(word, answerQuality(isCorrect, secondsTaken));
      markChanged(word);
      scheduleText = 'Next review: ' + describeInterval(word.interval);
    }
  }

  // 3. Wrong answer -> this word comes back a little later in this session
  if (!isCorrect) {
    const position = Math.min(REPEAT_GAP, session.queue.length);
    session.queue.splice(position, 0, { word: word, mode: mode, isRepeat: true });
  }

     // 3b. "All 3" -> the next format of this word comes after a few other cards
  if (isFirstTry && !isLastStep) {
    const nextStep = item.step + 1;
    const position = Math.min(STEP_GAP, session.queue.length);
    session.queue.splice(position, 0, {
      word: word, modes: item.modes, step: nextStep, mode: item.modes[nextStep], isRepeat: false
    });
  }

  // 4. Show the answer (audio is played here, still inside the tap)
  renderCardFace();
  renderFeedback(isCorrect, chosen, word, mode, scheduleText);
  renderProgress();
  byId('btnNext').classList.remove('hidden');
  byId('btnNext').scrollIntoView({ behavior: 'smooth', block: 'nearest' });   // phone: bring Next into view
  if (shouldPlayAudio('answer', mode)) {
    playWordAudio(word);
  }

  // 5. Save on this device, then sync a few seconds later
  if (isFirstTry) {
    try {
      if (!session.isPractice) {
        await vocabDb.saveWord(word);
      }
      await recordAnswer(isCorrect, current.wasNew && !session.isPractice);
      renderStreakBadge();
      scheduleSync();
    } catch (error) {
      showToast('Could not save progress: ' + error.message);
    }
  }
}

function renderFeedback(isCorrect, chosen, word, mode, scheduleText) {
  let html;
  if (isCorrect) {
    html = '<div class="result good">✅ Correct!</div>';
  } else {
    html = '<div class="result bad">❌ Not quite</div>';
    // Explain the wrong choice: what that card really means
    const chosenMeaning = (mode === 'vi-en') ? chosen.word.vietnamese : chosen.word.english;
    html += '<div class="hint">You chose “' + escapeHtml(chosen.text) + '” = ' + escapeHtml(chosenMeaning) + '</div>';
  }

  let exampleHtml = '';
  if (word.example) {
    exampleHtml = '<div class="answer-example">“' + escapeHtml(word.example) + '”</div>';
  }

  html += `
    <div class="answer">
      <div class="answer-english">${escapeHtml(word.english)} <span class="pos">${escapeHtml(word.pos)}</span></div>
      <div class="answer-vietnamese">${escapeHtml(word.vietnamese)}</div>
      ${exampleHtml}
      <div class="hint">${escapeHtml(scheduleText)}</div>
    </div>`;

  const feedback = byId('feedback');
  feedback.innerHTML = html;
  feedback.classList.remove('hidden');
}

function goNext() {
  const session = app.session;
  // Only after the current card is answered (also stops a double Enter from skipping a card)
  if (!session || !session.current || !session.current.answered) return;
  showNextCard();
}

function replayAudio() {
  const session = app.session;
  if (!session || !session.current) return;
  const current = session.current;
  if (!current.answered && !canHearBeforeAnswer(current.item.mode)) return;
  playWordAudio(current.item.word);
}

function finishSession() {
  const session = app.session;
  stopAudio();
  app.session = null;

  let percent = 0;
  if (session.answered > 0) {
    percent = Math.round(100 * session.correct / session.answered);
  }
  let text = 'You studied ' + session.answered + ' word(s): ' + session.correct
           + ' correct on the first try (' + percent + '%).';
  if (session.isPractice) {
    text += ' Practice mode – review dates were not changed.';
  }
  text += ' 🔥 Streak: ' + currentStreak() + ' day(s).';

  byId('summaryEmoji').textContent = percent >= 80 ? '🎉' : '💪';
  byId('summaryText').textContent = text;
  showView('summary');
  syncNow();                               // upload the session right away
}

/* ==========================================================================
   13. ADD / EDIT WORD
   ========================================================================== */

function fillPartOfSpeechSelects() {
  const optionsHtml = PARTS_OF_SPEECH.map(pos => '<option value="' + pos + '">' + pos + '</option>').join('');
  byId('fPos').innerHTML = optionsHtml;
  byId('listPos').innerHTML = '<option value="">All parts of speech</option>' + optionsHtml;
}

function renderTopicSuggestions() {
  const topics = new Map();      // key -> display name (no duplicates like "Energy" / "energy")
  TOPIC_SUGGESTIONS.forEach(name => topics.set(normalizeText(name), name));
  getTopics().forEach(([key, name]) => {
    if (!topics.has(key)) {
      topics.set(key, name);
    }
  });
  byId('topicSuggestions').innerHTML = Array.from(topics.values())
    .map(name => '<option value="' + escapeHtml(name) + '"></option>')
    .join('');
}

function resetForm() {
  app.form = { editingId: null, imageBlob: null, audioBlob: null, imageChanged: false, audioChanged: false };
  byId('wordForm').reset();
  byId('formTitle').textContent = 'Add a new word';
  byId('btnSave').textContent = '💾 Save word';
  byId('btnCancelEdit').classList.add('hidden');
  updateImagePreview();
  updateAudioStatus();
}

function startEditWord(id) {
  const word = app.words.find(item => item.id === id);
  if (!word) return;
  resetForm();
  app.form = { editingId: id, imageBlob: word.image, audioBlob: word.audio, imageChanged: false, audioChanged: false };
  byId('fEnglish').value = word.english;
  byId('fPos').value = word.pos;
  byId('fTopic').value = word.topic;
  byId('fVietnamese').value = word.vietnamese;
  byId('fExample').value = word.example;
  byId('formTitle').textContent = 'Edit word';
  byId('btnSave').textContent = '💾 Save changes';
  byId('btnCancelEdit').classList.remove('hidden');
  updateImagePreview();
  updateAudioStatus();
  showView('add');

  // Image/audio still in the cloud? Show them when they arrive (unless you changed them meanwhile)
  ensureMedia(word).then(changed => {
    if (!changed || app.form.editingId !== word.id) return;
    if (!app.form.imageChanged) {
      app.form.imageBlob = word.image;
      updateImagePreview();
    }
    if (!app.form.audioChanged) {
      app.form.audioBlob = word.audio;
      updateAudioStatus();
    }
  });
}

async function saveWordFromForm(event) {
  event.preventDefault();
  const english = byId('fEnglish').value.trim();
  const vietnamese = byId('fVietnamese').value.trim();
  const pos = byId('fPos').value;
  if (!english || !vietnamese) {
    showToast('Please fill in English and Vietnamese');
    return;
  }
  const editingId = app.form.editingId;

  // Same English + same part of speech already saved? Ask first.
  const duplicate = app.words.find(word =>
    word.id !== editingId
    && normalizeText(word.english) === normalizeText(english)
    && word.pos === pos);
  if (duplicate && !confirm('"' + english + '" (' + pos + ') is already in your list.\nSave it anyway?')) {
    return;
  }

  let word;
  if (editingId) {
    word = app.words.find(item => item.id === editingId);    // keeps its review data
    if (!word) {
      showToast('This word no longer exists');
      resetForm();
      return;
    }
  } else {
    word = normalizeWordRecord({ id: makeId(), createdAt: Date.now() });
  }
  word.english = english;
  word.vietnamese = vietnamese;
  word.pos = pos;
  word.topic = byId('fTopic').value.trim();
  word.example = byId('fExample').value.trim();

  // New or removed image/audio: the old cloud file is deleted, the new one uploaded at the next sync
  if (app.form.imageChanged) {
    await queueMediaDelete(word.imagePath);
    word.image = app.form.imageBlob;
    word.imagePath = '';
  }
  if (app.form.audioChanged) {
    await queueMediaDelete(word.audioPath);
    word.audio = app.form.audioBlob;
    word.audioPath = '';
  }
  markChanged(word);

  try {
    await vocabDb.saveWord(word);
  } catch (error) {
    showToast('Could not save: ' + error.message);
    return;
  }
  if (!editingId) {
    app.words.push(word);
  }
  scheduleSync();

  const keptTopic = word.topic;
  resetForm();
  if (editingId) {
    showToast('Updated “' + english + '”');
    showView('list');
  } else {
    showToast('Saved “' + english + '” ✔');
    byId('fTopic').value = keptTopic;     // you usually add several words of the same topic
    renderTopicSuggestions();
    byId('fEnglish').focus();
  }
}

async function setFormImage(file) {
  if (!file) return;
  try {
    app.form.imageBlob = await resizeImage(file);
    app.form.imageChanged = true;
    updateImagePreview();
  } catch (error) {
    showToast('Could not read the image: ' + error.message);
  }
}

function updateImagePreview() {
  showImageBlob('imagePreview', app.form.imageBlob);
  byId('imagePreviewBox').classList.toggle('hidden', !app.form.imageBlob);
}

function updateAudioStatus() {
  const audioBlob = app.form.audioBlob;
  if (audioBlob) {
    byId('audioStatus').textContent = '✔ Audio attached (' + Math.max(1, Math.round(audioBlob.size / 1024)) + ' KB)';
  } else {
    byId('audioStatus').textContent = 'No audio file – the browser voice will read the English word.';
  }
  byId('btnRemoveAudio').classList.toggle('hidden', !audioBlob);
}

function playFormAudio() {
  if (app.form.audioBlob) {
    playAudioBlob(app.form.audioBlob);
    return;
  }
  const english = byId('fEnglish').value.trim();
  if (english) {
    speakText(english);
  } else {
    showToast('Type the English word first');
  }
}

// Ctrl+V an image while on the "Add word" page
async function handlePaste(event) {
  if (!isViewActive('add')) return;
  const items = event.clipboardData ? Array.from(event.clipboardData.items) : [];
  const imageItem = items.find(item => item.kind === 'file' && item.type.startsWith('image/'));
  if (!imageItem) return;                   // normal text paste – let the browser do it
  event.preventDefault();
  await setFormImage(imageItem.getAsFile());
  showToast('Image pasted');
}

/* ==========================================================================
   14. WORD LIST
   ========================================================================== */

let listImageUrls = [];     // thumbnails' object URLs (freed on every re-render)

function statusBadge(word) {
  if (isNewWord(word)) {
    return '<span class="badge new">New</span>';
  }
  const today = todayString();
  if (word.due <= today) {
    return '<span class="badge due">Due</span>';
  }
  return '<span class="badge">Next ' + describeInterval(daysBetween(today, word.due)) + '</span>';
}

function getFilteredWords() {
  const search = normalizeText(byId('searchBox').value);
  const posFilter = byId('listPos').value;
  const topicFilter = byId('listTopic').value;
  const sortBy = byId('listSort').value;

  const words = app.words.filter(word => {
    if (posFilter && word.pos !== posFilter) return false;
    if (!matchesTopic(word, topicFilter)) return false;
    if (!search) return true;
    return normalizeText(word.english).includes(search) || normalizeText(word.vietnamese).includes(search);
  });

  words.sort((a, b) => {
    if (sortBy === 'oldest') return a.createdAt - b.createdAt;
    if (sortBy === 'az') return a.english.localeCompare(b.english);
    if (sortBy === 'due') {
      const dueA = isNewWord(a) ? '9999-12-31' : a.due;      // new words at the end
      const dueB = isNewWord(b) ? '9999-12-31' : b.due;
      return dueA.localeCompare(dueB);
    }
    return b.createdAt - a.createdAt;                          // newest first
  });
  return words;
}

function renderWordList() {
  fillTopicSelect(byId('listTopic'), byId('listTopic').value, 'All topics');

  listImageUrls.forEach(url => URL.revokeObjectURL(url));
  listImageUrls = [];

  const words = getFilteredWords();
  byId('listCount').textContent = words.length + ' of ' + app.words.length + ' words';

  if (app.words.length === 0) {
    byId('wordList').innerHTML = '<div class="panel">No words yet – open <b>Add word</b> to add your first one.</div>';
    return;
  }
  if (words.length === 0) {
    byId('wordList').innerHTML = '<div class="panel">No word matches your search.</div>';
    return;
  }

  byId('wordList').innerHTML = words.map(word => {
    let thumbnail = '<div class="thumb">🖼</div>';
    if (word.image) {
      const url = URL.createObjectURL(word.image);
      listImageUrls.push(url);
      thumbnail = '<img class="thumb" src="' + url + '" alt="">';
    } else if (word.imagePath) {
      thumbnail = '<div class="thumb" title="Downloading…">⏳</div>';
    }
    let topicTag = '';
    if (word.topic) {
      topicTag = '<span class="tag">' + escapeHtml(word.topic) + '</span>';
    }
    return `
      <div class="word-row" data-id="${escapeHtml(word.id)}">
        ${thumbnail}
        <div class="word-main">
          <div><strong>${escapeHtml(word.english)}</strong> <span class="pos">${escapeHtml(word.pos)}</span> ${topicTag}</div>
          <div class="word-vi">${escapeHtml(word.vietnamese)}</div>
        </div>
        ${statusBadge(word)}
        <div class="word-actions">
          <button data-action="play" title="Listen">🔊</button>
          <button data-action="edit" title="Edit">✏️</button>
          <button data-action="delete" title="Delete">🗑️</button>
        </div>
      </div>`;
  }).join('');
}

// Delete on this device now; other devices delete it after the next sync
async function deleteWord(word) {
  await queueMediaDelete(word.imagePath);
  await queueMediaDelete(word.audioPath);
  word.deleted = true;
  word.image = null;
  word.audio = null;
  word.imagePath = '';
  word.audioPath = '';
  markChanged(word);
  await vocabDb.saveWord(word);            // kept as a "deleted" marker until the cloud knows
  app.words = app.words.filter(item => item.id !== word.id);
  app.tombstones.push(word);
  scheduleSync();
}

async function handleListClick(event) {
  const button = event.target.closest('button[data-action]');
  if (!button) return;
  const row = button.closest('.word-row');
  const word = app.words.find(item => item.id === row.dataset.id);
  if (!word) return;

  const action = button.dataset.action;
  if (action === 'play') {
    playWordAudio(word);
  } else if (action === 'edit') {
    startEditWord(word.id);
  } else if (action === 'delete') {
    if (!confirm('Delete “' + word.english + '”?')) return;
    try {
      await deleteWord(word);
    } catch (error) {
      showToast('Could not delete: ' + error.message);
      return;
    }
    if (app.form.editingId === word.id) {
      resetForm();
    }
    renderWordList();
    showToast('Deleted “' + word.english + '”');
  }
}

/* ==========================================================================
   15. SETTINGS (kept per device: each device has its own voices)
   ========================================================================== */

async function saveSettings() {
  try {
    await vocabDb.saveMeta('settings', app.settings);
  } catch (error) {
    showToast('Could not save settings: ' + error.message);
  }
}

function renderSettings() {
  renderAccountPanel();
  byId('sNewPerDay').value = app.settings.newPerDay;
  byId('sAutoPlay').value = app.settings.autoPlay;
  byId('sImageWhen').value = app.settings.imageWhen;
  byId('sRate').value = app.settings.voiceRate;
  byId('sRateText').textContent = Number(app.settings.voiceRate).toFixed(1) + '×';
  renderVoiceOptions();
  renderBackupInfo();
}

function renderVoiceOptions() {
  const select = byId('sVoice');
  if (app.voices.length === 0) {
    select.innerHTML = '<option value="">(no English voice found on this device)</option>';
    return;
  }
  select.innerHTML = app.voices.map(voice =>
    '<option value="' + escapeHtml(voice.name) + '">' + escapeHtml(voice.name) + ' (' + escapeHtml(voice.lang) + ')</option>'
  ).join('');
  const selectedVoice = getSelectedVoice();
  select.value = selectedVoice ? selectedVoice.name : '';
}

function renderBackupInfo() {
  const days = daysSinceLastBackup();
  if (days === null) {
    byId('backupInfo').textContent = 'Last backup: never';
  } else if (days === 0) {
    byId('backupInfo').textContent = 'Last backup: ' + app.settings.lastExport + ' (today)';
  } else {
    byId('backupInfo').textContent = 'Last backup: ' + app.settings.lastExport + ' (' + days + ' days ago)';
  }
}

/* ==========================================================================
   16. BACKUP – export / import one .json file (images and audio included)
   ========================================================================== */

async function exportBackup() {
  try {
    app.settings.lastExport = todayString();
    const words = [];
    for (const word of app.words) {
      const copy = Object.assign({}, word);
      copy.image = word.image ? await blobToDataUrl(word.image) : null;
      copy.audio = word.audio ? await blobToDataUrl(word.audio) : null;
      delete copy.dirty;
      words.push(copy);
    }
    const historyRows = Object.values(app.historyRows).map(row => ({
      day: row.day, deviceId: row.deviceId, reviews: row.reviews,
      correct: row.correct, newWords: row.newWords, updatedAt: row.updatedAt
    }));
    const backup = {
      app: 'my-vocabulary',
      version: 2,
      exportedAt: new Date().toISOString(),
      settings: app.settings,
      historyRows: historyRows,
      words: words
    };

    // Download the file
    const fileBlob = new Blob([JSON.stringify(backup)], { type: 'application/json' });
    const url = URL.createObjectURL(fileBlob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'vocabulary-backup-' + todayString() + '.json';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);

    await saveSettings();
    renderBackupInfo();
    renderBackupBanner();
    showToast('Exported ' + words.length + ' words');
  } catch (error) {
    showToast('Export failed: ' + error.message);
  }
}

function dataUrlOrNull(value) {
  return (typeof value === 'string' && value.startsWith('data:')) ? dataUrlToBlob(value) : null;
}

async function importBackup(file) {
  try {
    const backup = JSON.parse(await file.text());
    if (!backup || !Array.isArray(backup.words)) {
      throw new Error('this is not a vocabulary backup file');
    }
    const message = 'Import ' + backup.words.length + ' words from this backup?\n'
                  + 'New words are added. A word you already have is replaced only if the file has a newer version.';
    if (!confirm(message)) return;

    // 1. Words – the newer version wins (this device or the file)
    const localById = new Map();
    app.words.concat(app.tombstones).forEach(word => localById.set(word.id, word));
    const wordsToSave = [];
    let added = 0;
    let updated = 0;
    backup.words.forEach(raw => {
      const record = Object.assign({}, raw, { image: dataUrlOrNull(raw.image), audio: dataUrlOrNull(raw.audio), dirty: true });
      const word = normalizeWordRecord(record);
      if (!word.english || !word.vietnamese || word.deleted) return;
      const local = localById.get(word.id);
      if (local && local.updatedAt >= word.updatedAt) return;
      if (local) {
        const wasDeletedHere = local.deleted;
        Object.assign(local, word);
        if (wasDeletedHere) {
          app.tombstones = app.tombstones.filter(item => item !== local);
          app.words.push(local);
        }
        wordsToSave.push(local);
        updated = updated + 1;
      } else {
        app.words.push(word);
        localById.set(word.id, word);
        wordsToSave.push(word);
        added = added + 1;
      }
    });
    await vocabDb.saveManyWords(wordsToSave);

    // 2. History
    const historyToSave = [];
    if (Array.isArray(backup.historyRows)) {
      // file from this version: rows per day and device, the newer row wins
      backup.historyRows.forEach(raw => {
        const key = historyKey(raw.day, raw.deviceId);
        const local = app.historyRows[key];
        const updatedAt = Number(raw.updatedAt) || 0;
        if (local && local.updatedAt >= updatedAt) return;
        app.historyRows[key] = {
          key: key, day: raw.day, deviceId: raw.deviceId,
          reviews: Number(raw.reviews) || 0, correct: Number(raw.correct) || 0,
          newWords: Number(raw.newWords) || 0, updatedAt: updatedAt, dirty: true
        };
        historyToSave.push(app.historyRows[key]);
      });
    } else if (backup.history) {
      // file from version 1: { day: stats } – kept as the device "imported"
      Object.entries(backup.history).forEach(([day, stats]) => {
        const key = historyKey(day, 'imported');
        const row = app.historyRows[key] || {
          key: key, day: day, deviceId: 'imported', reviews: 0, correct: 0, newWords: 0, updatedAt: 0, dirty: true
        };
        row.reviews = Math.max(row.reviews, Number(stats.reviews) || 0);
        row.correct = Math.max(row.correct, Number(stats.correct) || 0);
        row.newWords = Math.max(row.newWords, Number(stats.newWords) || 0);
        markChanged(row);
        app.historyRows[key] = row;
        historyToSave.push(row);
      });
    }
    await vocabDb.saveHistoryRows(historyToSave);
    rebuildHistoryTotals();

    // 3. Settings (but keep this device's voice)
    if (backup.settings) {
      const voiceName = app.settings.voiceName;
      app.settings = Object.assign({}, DEFAULT_SETTINGS, backup.settings, { voiceName: voiceName });
      await saveSettings();
    }

    renderSettings();
    renderStreakBadge();
    scheduleSync(500);
    showToast('Imported: ' + added + ' new, ' + updated + ' updated');
  } catch (error) {
    showToast('Import failed: ' + error.message);
  }
}

/* ==========================================================================
   17. EVENTS
   ========================================================================== */

function handleStudyKeys(event) {
  if (!app.session || !isViewActive('study')) return;
  if (event.ctrlKey || event.altKey || event.metaKey) return;

  const number = Number(event.key);
  if (event.key.length === 1 && number >= 1 && number <= OPTION_COUNT) {
    chooseOption(number - 1);
  } else if (event.key === 'Enter') {
    event.preventDefault();
    goNext();
  } else if (event.key === 'r' || event.key === 'R') {
    replayAudio();
  }
}

function bindEvents() {
  // Tabs
  document.querySelectorAll('.tab').forEach(tab => {
    tab.addEventListener('click', () => showView(tab.dataset.view));
  });

  // Learn dashboard
  document.querySelectorAll('input[name="studyMode"]').forEach(radio => {
    radio.addEventListener('change', () => {
      app.settings.studyMode = radio.value;
      saveSettings();
    });
  });
  byId('studyTopic').addEventListener('change', () => {
    app.settings.studyTopic = byId('studyTopic').value;
    saveSettings();
    renderDashboard();
  });
  byId('btnStart').addEventListener('click', () => startSession(false));
  byId('btnPractice').addEventListener('click', () => startSession(true));
  byId('btnBannerExport').addEventListener('click', exportBackup);

  // Study
  byId('options').addEventListener('click', event => {
    const button = event.target.closest('.option');
    if (button) {
      chooseOption(Number(button.dataset.index));
    }
  });
  byId('btnNext').addEventListener('click', goNext);
  byId('btnReplay').addEventListener('click', replayAudio);
  byId('btnQuit').addEventListener('click', () => {
    showView('learn');
    showToast('Progress saved');
    syncNow();
  });
  byId('btnSummaryBack').addEventListener('click', () => showView('learn'));
  document.addEventListener('keydown', handleStudyKeys);

  // Add / edit form
  byId('wordForm').addEventListener('submit', saveWordFromForm);
  byId('btnCancelEdit').addEventListener('click', () => {
    resetForm();
    showView('list');
  });
  byId('fImageFile').addEventListener('change', event => {
    setFormImage(event.target.files[0]);
  });
  byId('btnRemoveImage').addEventListener('click', () => {
    app.form.imageBlob = null;
    app.form.imageChanged = true;
    byId('fImageFile').value = '';
    updateImagePreview();
  });
  byId('fAudioFile').addEventListener('change', event => {
    const file = event.target.files[0];
    if (!file) return;
    app.form.audioBlob = new Blob([file], { type: file.type || 'audio/mpeg' });
    app.form.audioChanged = true;
    updateAudioStatus();
    playAudioBlob(app.form.audioBlob);
  });
  byId('btnRecord').addEventListener('click', toggleRecording);
  byId('btnPlayFormAudio').addEventListener('click', playFormAudio);
  byId('btnRemoveAudio').addEventListener('click', () => {
    app.form.audioBlob = null;
    app.form.audioChanged = true;
    byId('fAudioFile').value = '';
    updateAudioStatus();
  });
  document.addEventListener('paste', handlePaste);

  // Word list
  byId('searchBox').addEventListener('input', renderWordList);
  byId('listPos').addEventListener('change', renderWordList);
  byId('listTopic').addEventListener('change', renderWordList);
  byId('listSort').addEventListener('change', renderWordList);
  byId('wordList').addEventListener('click', handleListClick);

  // Settings
  byId('sNewPerDay').addEventListener('change', () => {
    const value = parseInt(byId('sNewPerDay').value, 10);
    if (Number.isFinite(value)) {
      app.settings.newPerDay = Math.min(500, Math.max(0, value));
    } else {
      app.settings.newPerDay = DEFAULT_SETTINGS.newPerDay;
    }
    byId('sNewPerDay').value = app.settings.newPerDay;
    saveSettings();
  });
  byId('sAutoPlay').addEventListener('change', () => {
    app.settings.autoPlay = byId('sAutoPlay').value;
    saveSettings();
  });
  byId('sImageWhen').addEventListener('change', () => {
    app.settings.imageWhen = byId('sImageWhen').value;
    saveSettings();
  });
  byId('sVoice').addEventListener('change', () => {
    app.settings.voiceName = byId('sVoice').value;
    saveSettings();
  });
  byId('sRate').addEventListener('input', () => {
    app.settings.voiceRate = Number(byId('sRate').value);
    byId('sRateText').textContent = app.settings.voiceRate.toFixed(1) + '×';
  });
  byId('sRate').addEventListener('change', saveSettings);
  byId('btnTestVoice').addEventListener('click', () => {
    speakText('This is how your words will sound: sustainable development.');
  });
  byId('btnExport').addEventListener('click', exportBackup);
  byId('btnImport').addEventListener('click', () => byId('importFile').click());
  byId('importFile').addEventListener('change', event => {
    const file = event.target.files[0];
    event.target.value = '';           // so the same file can be chosen again later
    if (file) {
      importBackup(file);
    }
  });

  bindCloudEvents();                    // sign in, sync now, online/offline… (cloud.js)
}

/* ==========================================================================
   18. START THE APP
   ========================================================================== */

// Offline mode: sw.js keeps a copy of the app files (only on https:// or localhost)
function registerServiceWorker() {
  const supported = 'serviceWorker' in navigator;
  const secureHost = location.protocol === 'https:' || location.hostname === 'localhost';
  if (supported && secureHost) {
    navigator.serviceWorker.register('sw.js').catch(error => {
      console.warn('Offline mode is not available:', error);
    });
  }
}

async function init() {
  try {
    database = await openDatabase();
    database.onversionchange = () => {
      database.close();
      showToast('A newer version was opened in another tab – please reload this one');
    };
    app.deviceId = await loadDeviceId();
    const savedSettings = await vocabDb.getMeta('settings');
    app.settings = Object.assign({}, DEFAULT_SETTINGS, savedSettings || {});
    app.mediaDeletes = (await vocabDb.getMeta('mediaDeletes')) || [];

    const records = (await vocabDb.getAllWords()).map(normalizeWordRecord);
    app.words = records.filter(word => !word.deleted);
    app.tombstones = records.filter(word => word.deleted);

    const historyRows = await vocabDb.getAllHistoryRows();
    historyRows.forEach(row => {
      app.historyRows[row.key] = row;
    });
    await migrateOldHistory();
    rebuildHistoryTotals();
    await loadCloudState();
  } catch (error) {
    document.querySelector('main').innerHTML =
      '<div class="panel">❌ Cannot open the browser database (IndexedDB): ' + escapeHtml(error.message)
      + '<br>Use Chrome, Edge or Safari, and not a private (InPrivate / Incognito) window.</div>';
    return;
  }

  // Ask the browser to keep this data even when the disk is almost full
  if (navigator.storage && navigator.storage.persist) {
    navigator.storage.persist().catch(() => {});
  }
  registerServiceWorker();

  // Text-to-speech voices load a little later in Chrome / Edge / Safari
  if ('speechSynthesis' in window) {
    loadVoices();
    speechSynthesis.onvoiceschanged = loadVoices;
  }

  fillPartOfSpeechSelects();
  bindEvents();
  resetForm();
  showView('learn');
  renderSyncBadge();
  if (cloud.session) {
    syncNow();
  }
}

init();
