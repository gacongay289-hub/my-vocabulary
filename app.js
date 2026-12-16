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
  'listen-vi': '🎧 Listening',
  'syn': '≈ Synonym',
  'ant': '≠ Antonym',
  'write-en': '✍️ Write English',
  'write-syn': '✍️ Write ≈',
  'write-ant': '✍️ Write ≠'
};

// The order one word goes through in a session (easy to hard).
// ≈ / ≠ only for words that have synonyms / antonyms,
// EN → VI, 🎧, VI → EN and ✍️ English only for words that have a Vietnamese meaning.
// "All formats" = the first 5 (choose a card); "✍️ Writing" = the last 3 (type the answer).
const FORMAT_ORDER = ['en-vi', 'listen-vi', 'syn', 'ant', 'vi-en', 'write-en', 'write-syn', 'write-ant'];
const VIETNAMESE_FORMATS = ['en-vi', 'listen-vi', 'vi-en'];
const WRITE_FORMATS = ['write-en', 'write-syn', 'write-ant'];

const DEFAULT_SETTINGS = {
  studyMode: 'all',       // 'all' | 'synant' | 'en-vi' | 'vi-en' | 'listen-vi' | 'write' | 'mixed'
  writeCount: 1,          // ✍️ how many synonyms / antonyms to write on one card: 1, 2 or 3
  studyTopic: '',         // '' = all topics
  newPerDay: 10,          // max NEW words per day (all devices together)
  autoPlay: 'auto',       // 'auto' | 'question' | 'answer' | 'off'
  imageWhen: 'question',  // 'question' | 'answer'
  voiceName: '',          // '' = choose an English voice automatically
  voiceRate: 0.9,         // text-to-speech speed
  ttsAccent: 'uk',        // accent of audio files made automatically: 'uk' | 'us'
  ttsEngine: 'local',     // who makes them: 'local' (Kokoro in this browser) | 'cloud' (Edge Function)
  speechHere: null,       // make them on this device? null = yes on a computer, no on a phone
  kokoroReady: false,     // the Kokoro voice model is already downloaded in this browser
  autoSpeech: true,       // make audio files automatically after each sync
  lastExport: ''          // date of the last backup, 'YYYY-MM-DD'
};

const OPTION_COUNT = 4;              // answer cards per question
const PRACTICE_SIZE = 10;            // words in one practice session
const FAST_ANSWER_SECONDS = 5;       // correct within 5 s  -> "easy"
const SLOW_ANSWER_SECONDS = 12;      // correct after 12 s  -> "hard"
const WRITE_FAST_SECONDS = 10;       // ✍️ typing takes longer: per box, within 10 s -> "easy"
const WRITE_SLOW_SECONDS = 25;       // ✍️ per box, after 25 s -> "hard"
const MAX_WRITE_COUNT = 3;           // ✍️ at most 3 boxes on one card
const REPEAT_GAP = 3;                // a wrong word comes back after 3 other cards
const STEP_GAP = 5;                  // "All formats": the next format of a word comes after 5 other cards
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

// "cut down on, decrease ,  lower" -> ['cut down on', 'decrease', 'lower']
// (split by comma or semicolon, no empty items, no duplicates)
function splitList(text) {
  const items = [];
  const seenKeys = new Set();
  String(text || '').split(/[,;\n]/).forEach(part => {
    const item = part.trim().replace(/\s+/g, ' ');
    const key = normalizeText(item);
    if (item && !seenKeys.has(key)) {
      seenKeys.add(key);
      items.push(item);
    }
  });
  return items;
}

// ['cut down on', 'decrease'] -> "cut down on, decrease" (how lists are saved)
function joinList(items) {
  return items.join(', ');
}

function cleanList(text) {
  return joinList(splitList(text));
}

// Pronunciation as shown: "səˈsteɪnəbl" -> "/səˈsteɪnəbl/" ([…] and /…/ are kept as typed)
function formatIpa(text) {
  const ipa = String(text || '').trim();
  if (!ipa) return '';
  if (ipa.startsWith('/') || ipa.startsWith('[')) return ipa;
  return '/' + ipa + '/';
}

function randomItem(items) {
  return items[Math.floor(Math.random() * items.length)];
}

// Read / fill a form field that may be missing in an older cached index.html
function fieldValue(id) {
  const element = byId(id);
  return element ? element.value : '';
}

function setFieldValue(id, value) {
  const element = byId(id);
  if (element) {
    element.value = value;
  }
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
     pronunciation: '' (IPA, e.g. "/səˈsteɪnəbl/"),
     synonyms: '' / antonyms: '' (lists separated by commas),
     image: Blob | null, imagePath: '' (file path in the cloud),
     audio: Blob | null, audioPath: '', audioSource: 'own' | 'tts' | '',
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
  form: { editingId: null, imageBlob: null, audioBlob: null, audioSource: '', imageChanged: false, audioChanged: false },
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
    pronunciation: String(raw.pronunciation || '').trim(),   // IPA, e.g. "/səˈsteɪnəbl/"
    synonyms: cleanList(raw.synonyms),            // "cut down on, decrease"
    antonyms: cleanList(raw.antonyms),            // "increase"
    image: raw.image || null,
    imagePath: String(raw.imagePath || ''),
    audio: raw.audio || null,
    audioPath: String(raw.audioPath || ''),
    audioSource: guessAudioSource(raw),           // 'own' (your recording/file) | 'tts' (made automatically) | ''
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

// Where a word's audio came from. Files made by the voice service are named "…/audio-tts-…".
function guessAudioSource(raw) {
  if (raw.audioSource === 'tts' || raw.audioSource === 'own') return raw.audioSource;
  if (/\/audio-tts-[^\/]*$/.test(String(raw.audioPath || ''))) return 'tts';
  return (raw.audioPath || raw.audio) ? 'own' : '';
}

// Settings saved by older versions: "All 3" is now "All formats"
function upgradeSettings(settings) {
  if (settings.studyMode === 'all3') {
    settings.studyMode = 'all';
  }
  const writeCount = Number(settings.writeCount);
  settings.writeCount = (writeCount >= 1 && writeCount <= MAX_WRITE_COUNT) ? Math.round(writeCount) : 1;
  return settings;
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

// Turn an answer into an SM-2 quality score (0–5).
// fastSeconds / slowSeconds: optional – typing (✍️) gets more time than choosing a card.
function answerQuality(isCorrect, secondsTaken, fastSeconds, slowSeconds) {
  const fastLimit = fastSeconds || FAST_ANSWER_SECONDS;
  const slowLimit = slowSeconds || SLOW_ANSWER_SECONDS;
  if (!isCorrect) return 1;                                // forgot
  if (secondsTaken <= fastLimit) return 5;                 // easy
  if (secondsTaken >= slowLimit) return 3;                 // hard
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

let currentAudio = null;      // the <audio> element while a file plays (null = nothing playing)
let currentAudioUrl = null;
let sharedAudio = null;       // ONE <audio> element for the whole app (see unlockAudio)
let audioUnlocked = false;    // iPhone / iPad: true once a tap has played sound
let audioRequest = 0;         // +1 for every new sound: a late download never plays over the next card
let lastAudioProblem = '';    // the last playing problem (shown in Settings → Audio files)
let silentAudioUrl = '';
const retriedAudioIds = new Set();   // words whose file was downloaded again after it could not play
const AUDIO_WAIT_MS = 5000;   // a file still downloading: wait at most 5 s, then use the browser voice

function isAppleTouchDevice() {
  const appleTablet = navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent);
  return /iPhone|iPad|iPod/.test(navigator.userAgent) || appleTablet;
}

function getSharedAudio() {
  if (!sharedAudio) {
    sharedAudio = document.createElement('audio');
    sharedAudio.preload = 'auto';
    sharedAudio.setAttribute('playsinline', '');
    sharedAudio.addEventListener('ended', () => {
      if (currentAudio === sharedAudio) {
        currentAudio = null;
      }
    });
  }
  return sharedAudio;
}

// 0.1 s of silence as a WAV file (to unlock sound on iPhone)
function getSilentAudioUrl() {
  if (!silentAudioUrl) {
    const sampleRate = 8000;
    const sampleCount = 800;
    const buffer = new ArrayBuffer(44 + sampleCount * 2);    // the samples stay 0 = silence
    const view = new DataView(buffer);
    const writeText = (offset, text) => {
      for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
    };
    writeText(0, 'RIFF');
    view.setUint32(4, 36 + sampleCount * 2, true);
    writeText(8, 'WAVE');
    writeText(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);           // PCM
    view.setUint16(22, 1, true);           // mono
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeText(36, 'data');
    view.setUint32(40, sampleCount * 2, true);
    silentAudioUrl = URL.createObjectURL(new Blob([buffer], { type: 'audio/wav' }));
  }
  return silentAudioUrl;
}

// iPhone / iPad: Safari only lets sound start from a tap. Playing a silent sound on your
// first tap "unlocks" the app's <audio> element, so later sounds can play too – e.g. a file
// that finished downloading a second after the card appeared.
function unlockAudio() {
  if (audioUnlocked || !isAppleTouchDevice()) return;
  if (currentAudio) {                      // this tap already started a real sound
    audioUnlocked = true;
    return;
  }
  const audio = getSharedAudio();
  audio.src = getSilentAudioUrl();
  const attempt = audio.play();
  if (attempt && attempt.then) {
    attempt.then(() => {
      audioUnlocked = true;
      if (!currentAudio) {
        audio.pause();                     // never stop a real sound that started meanwhile
      }
    }).catch(() => {
      // not unlocked yet (e.g. a real sound took over): the next tap tries again
    });
  }
}

function stopAudio() {
  audioRequest = audioRequest + 1;         // a sound still waiting for its download will not play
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

// Play an audio Blob. Resolves to what happened: 'file' | 'voice' | 'blocked' | 'stopped'.
// If the file cannot play: download it again once (iPhone), else read fallbackText aloud.
function playAudioBlob(blob, fallbackText, word) {
  stopAudio();
  const request = audioRequest;
  const audio = getSharedAudio();
  currentAudioUrl = URL.createObjectURL(blob);
  audio.src = currentAudioUrl;
  currentAudio = audio;
  const attempt = audio.play() || Promise.resolve();
  return attempt.then(() => {
    lastAudioProblem = '';
    return 'file';
  }).catch(error => {
    if (request !== audioRequest || error.name === 'AbortError') {
      return 'stopped';                    // another sound started, or it was stopped on purpose
    }
    return handleAudioError(error, fallbackText, word, request);
  });
}

async function handleAudioError(error, fallbackText, word, request) {
  console.warn('Cannot play the audio file:', error);
  if (error.name === 'NotAllowedError') {
    // The browser wants a tap first (the voice would be blocked too)
    lastAudioProblem = 'The browser blocked the sound until you tap – tap 🔊 to hear the word.';
    showToast('🔊 Tap the speaker button to hear the word');
    return 'blocked';
  }
  // The file could not be read or played. On iPhone a file kept in the browser database can go bad:
  // throw the copy on this device away and download it again from the cloud (once per word).
  if (word && word.audioPath && !retriedAudioIds.has(word.id) && typeof ensureMedia === 'function') {
    retriedAudioIds.add(word.id);
    word.audio = null;
    await ensureMedia(word);
    if (request === audioRequest && word.audio) {
      return playAudioBlob(word.audio, fallbackText, word);
    }
  }
  lastAudioProblem = 'An audio file could not be played on this device (' + error.name + ').';
  if (request === audioRequest && fallbackText) {
    speakText(fallbackText);
    return 'voice';
  }
  return 'stopped';
}

// Resolves to 'file' | 'voice' | 'blocked' | 'stopped' (see playAudioBlob)
function playWordAudio(word) {
  if (word.audio) {
    return playAudioBlob(word.audio, word.english, word);
  }
  // The audio file is in the cloud but not on this device yet: download it now, then play it
  if (word.audioPath && typeof ensureMedia === 'function') {
    stopAudio();
    const request = audioRequest;
    const timeout = new Promise(resolve => setTimeout(resolve, AUDIO_WAIT_MS));
    return Promise.race([ensureMedia(word), timeout]).then(() => {
      if (request !== audioRequest) return 'stopped';      // you moved on to another card
      if (word.audio) {
        return playAudioBlob(word.audio, word.english, word);
      }
      speakText(word.english);
      return 'voice';
    });
  }
  // No audio file for this word: the browser voice reads it
  speakText(word.english);
  return Promise.resolve('voice');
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
      app.form.audioSource = 'own';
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
  // Leaving a study session: answers are already saved after every card.
  // "All 3" words you left halfway get their review date from the formats you did answer.
  if (app.session && viewName !== 'study') {
    const leftSession = app.session;
    app.session = null;
    stopAudio();
    saveUnfinishedWords(leftSession);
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
   10b. SYNONYMS & ANTONYMS – linked both ways
   If "reduce" lists "decrease" as a synonym, "decrease" (a word in your list or
   just a phrase) is also a synonym of "reduce", and the other way round.
   links.synonyms / links.antonyms: normalized text -> Map(normalized text -> text as typed)
   ========================================================================== */

function buildLinkIndex(words) {
  const links = { synonyms: new Map(), antonyms: new Map() };
  words.forEach(word => {
    splitList(word.synonyms).forEach(other => addLink(links.synonyms, word.english, other));
    splitList(word.antonyms).forEach(other => addLink(links.antonyms, word.english, other));
  });
  return links;
}

function addLink(linkMap, textA, textB) {
  const keyA = normalizeText(textA);
  const keyB = normalizeText(textB);
  if (!keyA || !keyB || keyA === keyB) return;
  if (!linkMap.has(keyA)) linkMap.set(keyA, new Map());
  if (!linkMap.has(keyB)) linkMap.set(keyB, new Map());
  linkMap.get(keyA).set(keyB, textB.trim());
  linkMap.get(keyB).set(keyA, textA.trim());
}

// e.g. linkedTexts(links.synonyms, 'reduce') -> ['cut down on', 'decrease']
function linkedTexts(linkMap, text) {
  const found = linkMap.get(normalizeText(text));
  return found ? Array.from(found.values()) : [];
}

// Same, as normalized keys (to compare texts)
function linkedKeys(linkMap, text) {
  const found = linkMap.get(normalizeText(text));
  return found ? Array.from(found.keys()) : [];
}

function isWriteMode(mode) {
  return WRITE_FORMATS.includes(mode);
}

// Formats this word CAN have, from what you filled in
function availableFormats(word, links) {
  const hasVietnamese = word.vietnamese !== '';
  const hasSynonyms = linkedTexts(links.synonyms, word.english).length > 0;
  const hasAntonyms = linkedTexts(links.antonyms, word.english).length > 0;
  const canWrite = Boolean(byId('writeBox'));          // an older cached index.html has no typing box
  return FORMAT_ORDER.filter(format => {
    if (isWriteMode(format) && !canWrite) return false;
    if (format === 'syn' || format === 'write-syn') return hasSynonyms;
    if (format === 'ant' || format === 'write-ant') return hasAntonyms;
    return hasVietnamese;                               // EN → VI, 🎧, VI → EN, ✍️ English
  });
}

// The formats one word goes through in this session (empty = the word is skipped)
function pickModes(word, links) {
  const available = availableFormats(word, links);
  const setting = app.settings.studyMode;
  if (setting === 'synant') {
    return available.filter(format => format === 'syn' || format === 'ant');
  }
  if (setting === 'write') {
    return available.filter(format => isWriteMode(format));  // ✍️ English, ✍️ ≈, ✍️ ≠
  }
  if (setting === 'mixed') {
    return available.length > 0 ? [randomItem(available)] : [];   // choosing AND writing formats
  }
  if (VIETNAMESE_FORMATS.includes(setting)) {
    return available.includes(setting) ? [setting] : [];     // one fixed format
  }
  return available.filter(format => !isWriteMode(format));  // 'all' (or an unknown value): every card format
}

/* ==========================================================================
   11. LEARN DASHBOARD
   ========================================================================== */

function matchesTopic(word, topicKey) {
  return !topicKey || normalizeText(word.topic) === topicKey;
}

// links: optional, pass it when you already built it (faster)
function getDueWords(topicKey, links) {
  const linkIndex = links || buildLinkIndex(app.words);
  const today = todayString();
  return app.words.filter(word => !isNewWord(word) && word.due <= today && matchesTopic(word, topicKey)
                                  && pickModes(word, linkIndex).length > 0);
}

function getNewWords(topicKey, links) {
  const linkIndex = links || buildLinkIndex(app.words);
  return app.words
    .filter(word => isNewWord(word) && matchesTopic(word, topicKey) && pickModes(word, linkIndex).length > 0)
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
  // ✍️ "How many to write" only matters when writing cards can come
  const writeCountRow = byId('writeCountRow');
  if (writeCountRow) {
    const showCount = app.settings.studyMode === 'write' || app.settings.studyMode === 'mixed';
    writeCountRow.classList.toggle('hidden', !showCount);
    setFieldValue('writeCount', String(app.settings.writeCount));
  }

  // Numbers
  const links = buildLinkIndex(app.words);
  const dueWords = getDueWords(topicKey, links);
  const waitingNewWords = getNewWords(topicKey, links);
  const todayNewWords = waitingNewWords.slice(0, newWordsLeftToday());
  const dueCount = dueWords.length;
  const waitingNewCount = waitingNewWords.length;
  const newCount = todayNewWords.length;
  let cardCount = 0;                                      // one card per word per format
  dueWords.concat(todayNewWords).forEach(word => {
    cardCount = cardCount + pickModes(word, links).length;
  });
  byId('statDue').textContent = dueCount;
  byId('statNew').textContent = newCount;
  byId('statTotal').textContent = app.words.length;
  byId('statStreak').textContent = currentStreak();
  renderStreakBadge();

  // Start buttons
  const enoughWords = app.words.length >= OPTION_COUNT;
  const wordCount = dueCount + newCount;
  const startButton = byId('btnStart');
  startButton.disabled = !enoughWords || wordCount === 0;
  startButton.textContent = wordCount > 0 ? '▶ Start learning (' + wordCount + ')' : '✓ Done for today';
  byId('btnPractice').disabled = !enoughWords;

  let hint;
  if (!enoughWords) {
    hint = 'Add at least ' + OPTION_COUNT + ' words to start (you have ' + app.words.length + ').';
  } else if (wordCount === 0) {
    hint = '🎉 Nothing due. Come back tomorrow, or practice (practice does not change review dates).';
  } else {
    hint = dueCount + ' review(s) + ' + newCount + ' new word(s)';
    if (app.settings.studyMode === 'all') {
      hint += ' = ' + cardCount + ' cards (each word in all its formats: EN → VI, 🎧, ≈, ≠, VI → EN).';
    } else if (app.settings.studyMode === 'synant') {
      hint += ' with synonyms / antonyms = ' + cardCount + ' cards (≈ and ≠ only).';
    } else if (app.settings.studyMode === 'write') {
      hint += ' = ' + cardCount + ' cards (you type: ✍️ the English word, ≈ synonyms, ≠ antonyms).';
    } else {
      hint += '.';
    }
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
     queue: [ card ],   cards still to show
        card = { word, modes, step, mode, isRepeat, prompt, answer }
        modes : the formats this word goes through, e.g. ['en-vi'] or all of them
        step  : which of them this card is (0, 1, 2 …), mode = modes[step]
        prompt: ≈ card – the synonym shown ("cut down on"), the answer is the word
        answer: ≠ card – the antonym to find ("increase")
     total: cards in this session (words × formats),
     wordCount: words in this session,
     answered / correct: first-try results (one per card),
     results: Map word id -> { word, qualities: [one per format], scheduled },
     links: synonym / antonym index (see 10b),
     isPractice: true = practice (review dates are not changed),
     current: { item, options, startTime, answered, wasNew }
   }
   The review date of a word changes ONCE, after its last format.
   ========================================================================== */

// One card = one word in one format. A ≈ / ≠ card picks which synonym / antonym it uses
// when it is made, so the repeat after a mistake asks the same one again.
function makeCard(word, modes, step, links) {
  const mode = modes[step];
  const card = { word: word, modes: modes, step: step, mode: mode, isRepeat: false, prompt: '', answer: '' };
  if (mode === 'syn') {
    card.prompt = randomItem(linkedTexts(links.synonyms, word.english));   // shown; answer = the word
  }
  if (mode === 'ant') {
    card.answer = randomItem(linkedTexts(links.antonyms, word.english));   // to find
  }
  // ✍️ how many boxes: 1 for the English word; for ≈ / ≠ your setting (1–3),
  // but never more than the list has. Kept when the card comes back after a mistake.
  card.writeCount = 1;
  if (mode === 'write-syn' || mode === 'write-ant') {
    const listSize = writeList(word, mode, links).length;
    card.writeCount = Math.max(1, Math.min(Number(app.settings.writeCount) || 1, listSize));
  }
  return card;
}

function getWordResult(session, word) {
  let result = session.results.get(word.id);
  if (!result) {
    result = { word: word, qualities: [], scheduled: false };
    session.results.set(word.id, result);
  }
  return result;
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

// You left a session early: words that did only some of their formats
// get their review date from the formats you answered
async function saveUnfinishedWords(session) {
  if (session.isPractice) return;
  const changedWords = [];
  session.results.forEach(result => {
    if (scheduleWord(result.word, result)) {
      changedWords.push(result.word);
    }
  });
  if (changedWords.length === 0) return;
  try {
    await vocabDb.saveManyWords(changedWords);
    scheduleSync();
  } catch (error) {
    showToast('Could not save progress: ' + error.message);
  }
}

function startSession(isPractice) {
  if (app.words.length < OPTION_COUNT) {
    showToast('Add at least ' + OPTION_COUNT + ' words first');
    return;
  }
  const topicKey = app.settings.studyTopic;
  const links = buildLinkIndex(app.words);
  let words;
  if (isPractice) {
    const pool = app.words.filter(word => matchesTopic(word, topicKey) && pickModes(word, links).length > 0);
    words = shuffle(pool.slice()).slice(0, PRACTICE_SIZE);
  } else {
    const dueWords = getDueWords(topicKey, links);
    const newWords = getNewWords(topicKey, links).slice(0, newWordsLeftToday());
    words = shuffle(dueWords.concat(newWords));
  }
  if (words.length === 0) {
    showToast('Nothing to study for this topic and format');
    return;
  }

  // First card of every word; the next formats are added while you study (see chooseOption)
  const queue = words.map(word => makeCard(word, pickModes(word, links), 0, links));
  let total = 0;
  queue.forEach(item => {
    total = total + item.modes.length;
  });

  app.session = {
    queue: queue,
    total: total,
    wordCount: words.length,
    answered: 0,
    correct: 0,
    results: new Map(),
    links: links,
    isPractice: isPractice,
    current: null
  };
  showView('study');
  showNextCard();
}

// Build the answer cards: 1 correct + up to 3 wrong.
// A wrong answer is never a synonym of the right one (that would be a 2nd correct answer).
// Wrong answers with the same part of speech are chosen first (harder to guess).
function buildOptions(word, mode, card) {
  const links = (app.session && app.session.links) || buildLinkIndex(app.words);
  if (mode === 'syn') return buildSynonymOptions(word, card, links);
  if (mode === 'ant') return buildAntonymOptions(word, card, links);

  const answerField = (mode === 'vi-en') ? 'english' : 'vietnamese';
  const questionField = (mode === 'vi-en') ? 'vietnamese' : 'english';
  const questionText = normalizeText(word[questionField]);
  const options = [{ text: word[answerField], isCorrect: true, word: word, kind: 'answer' }];
  const synonymKeys = new Set(linkedKeys(links.synonyms, word.english));

  // Skip: words with the same question text ("reduce" and "decrease" are both "giảm"),
  // synonyms of this word, and words without a Vietnamese meaning when the answer is Vietnamese
  const otherWords = app.words.filter(other =>
    other.id !== word.id
    && normalizeText(other[questionField]) !== questionText
    && !synonymKeys.has(normalizeText(other.english))
    && normalizeText(other[answerField]) !== '');
  const candidates = sortByPos(otherWords, word.pos).map(other =>
    ({ text: other[answerField], word: other, kind: 'word' }));
  return fillOptions(options, candidates, new Set());
}

// ≈ card: the synonym is shown ("cut down on") – find the word it means (reduce)
function buildSynonymOptions(word, card, links) {
  const options = [{ text: word.english, isCorrect: true, word: word, kind: 'answer' }];

  // Texts that would ALSO be right: the shown phrase itself, every synonym of the word,
  // and synonyms of those synonyms
  const blocked = new Set([normalizeText(card.prompt), normalizeText(word.english)]);
  linkedKeys(links.synonyms, card.prompt).forEach(key => blocked.add(key));
  linkedKeys(links.synonyms, word.english).forEach(key => {
    blocked.add(key);
    linkedKeys(links.synonyms, key).forEach(secondKey => blocked.add(secondKey));
  });

  // 1 tricky wrong answer: an OPPOSITE of the word (reduce ≠ increase)
  const candidates = [];
  const antonyms = shuffle(linkedTexts(links.antonyms, word.english));
  if (antonyms.length > 0) {
    candidates.push({ text: antonyms[0], word: null, kind: 'antonym' });
  }
  // then other words – not ones with the same Vietnamese meaning
  const vietnameseKey = normalizeText(word.vietnamese);
  const otherWords = app.words.filter(other =>
    other.id !== word.id && !(vietnameseKey && normalizeText(other.vietnamese) === vietnameseKey));
  sortByPos(otherWords, word.pos).forEach(other => {
    candidates.push({ text: other.english, word: other, kind: 'word' });
  });
  return fillOptions(options, candidates, blocked);
}

// ≠ card: the word is shown (reduce) – find its OPPOSITE (increase)
function buildAntonymOptions(word, card, links) {
  const options = [{ text: card.answer, isCorrect: true, word: null, kind: 'answer' }];

  // Texts that would ALSO be right: every opposite of the word, synonyms of those opposites,
  // and opposites of the word's synonyms
  const blocked = new Set([normalizeText(card.answer), normalizeText(word.english)]);
  linkedKeys(links.antonyms, word.english).forEach(key => {
    blocked.add(key);
    linkedKeys(links.synonyms, key).forEach(synonymKey => blocked.add(synonymKey));
  });
  linkedKeys(links.synonyms, word.english).forEach(synonymKey => {
    linkedKeys(links.antonyms, synonymKey).forEach(key => blocked.add(key));
  });

  // Up to 2 tricky wrong answers: words with the SAME meaning (reduce ≈ decrease)
  const candidates = [];
  shuffle(linkedTexts(links.synonyms, word.english)).slice(0, 2).forEach(text => {
    candidates.push({ text: text, word: null, kind: 'synonym' });
  });
  // then other words
  const otherWords = app.words.filter(other => other.id !== word.id);
  sortByPos(otherWords, word.pos).forEach(other => {
    candidates.push({ text: other.english, word: other, kind: 'word' });
  });
  return fillOptions(options, candidates, blocked);
}

// Same part of speech first (harder to guess), each group shuffled
function sortByPos(words, pos) {
  const samePos = shuffle(words.filter(other => other.pos === pos));
  const differentPos = shuffle(words.filter(other => other.pos !== pos));
  return samePos.concat(differentPos);
}

// Add wrong answers until there are 4 cards: no empty text, no text twice, nothing blocked
function fillOptions(options, candidates, blocked) {
  const usedKeys = new Set(options.map(option => normalizeText(option.text)));
  for (const candidate of candidates) {
    if (options.length >= OPTION_COUNT) break;
    const key = normalizeText(candidate.text);
    if (!key || usedKeys.has(key) || blocked.has(key)) continue;
    usedKeys.add(key);
    options.push({ text: candidate.text, isCorrect: false, word: candidate.word, kind: candidate.kind });
  }
  return shuffle(options);
}

// In VI → EN the English audio gives the answer away, so it waits until you answer
// (unless you chose "Always when the card appears" in Settings).
// Same for ✍️ English: you see the Vietnamese and write the word yourself.
function canHearBeforeAnswer(mode) {
  const audioGivesAnswer = (mode === 'vi-en' || mode === 'write-en');
  return !audioGivesAnswer || app.settings.autoPlay === 'question';
}

// 🔊 reads the big text on the card: the synonym on a ≈ card, otherwise the word
function playCardAudio(card) {
  if (card.mode === 'syn') {
    speakText(card.prompt);
  } else {
    playWordAudio(card.word);
  }
}

// moment = 'question' (card appears) or 'answer' (after you choose)
function shouldPlayAudio(moment, mode) {
  const setting = app.settings.autoPlay;
  if (mode === 'listen-vi') return moment === 'question';    // listening always plays first
  if (setting === 'off') return false;
  if (setting === 'question') return moment === 'question';
  if (setting === 'answer') return moment === 'answer';
  // 'auto'
  if (mode === 'vi-en' || mode === 'write-en') return moment === 'answer';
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
    options: isWriteMode(item.mode) ? [] : buildOptions(item.word, item.mode, item),   // ✍️ no cards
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
  renderWriteBox();
  renderProgress();
  byId('feedback').classList.add('hidden');
  byId('btnNext').classList.add('hidden');
  window.scrollTo(0, 0);                  // phone: start each card at the top
  focusFirstWriteBox();

  if (shouldPlayAudio('question', item.mode)) {
    playCardAudio(item);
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

  // Tags at the top of the card ("EN → VI · 1/5" in "All formats")
  let formatText = MODE_LABELS[mode];
  if (current.item.modes.length > 1) {
    formatText += ' · ' + (current.item.step + 1) + '/' + current.item.modes.length;
  }
  let tags = '<span class="tag">' + formatText + '</span>';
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

  // Image: a hint on the question, or only after answering (Settings).
  // On a ≈ card the image would show the answer, so it waits until you answer.
  const imageOnQuestion = app.settings.imageWhen === 'question' && mode !== 'syn';
  const showImage = Boolean(word.image) && (revealed || imageOnQuestion);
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
  } else if (mode === 'syn') {
    // the big text is the synonym, not the word: its pronunciation would not fit (shown after answering)
    setPromptText(prompt, current.item.prompt, '', 'Which word has the SAME meaning?');
  } else if (mode === 'ant') {
    setPromptText(prompt, word.english, word.pronunciation, 'Which word means the OPPOSITE?');
  } else if (mode === 'write-en') {
    setPromptText(prompt, word.vietnamese, '', writeQuestion(current.item));
    prompt.classList.add('vietnamese');
  } else if (mode === 'write-syn' || mode === 'write-ant') {
    setPromptText(prompt, word.english, word.pronunciation, writeQuestion(current.item));
  } else {
    // EN → VI, or Listening after answering: pronunciation under the big word
    setPromptText(prompt, word.english, word.pronunciation, '');
  }

  // 🔊 button
  byId('btnReplay').classList.toggle('hidden', !revealed && !canHearBeforeAnswer(mode));
}

// Big text, then (if any) its pronunciation and a small question line under it.
// Built with textContent: what you typed is never run as HTML.
function setPromptText(prompt, text, pronunciation, question) {
  prompt.textContent = text;
  if (pronunciation) {
    const ipaLine = document.createElement('div');
    ipaLine.className = 'card-ipa';
    ipaLine.textContent = formatIpa(pronunciation);
    prompt.appendChild(ipaLine);
  }
  if (question) {
    const questionLine = document.createElement('div');
    questionLine.className = 'card-question';
    questionLine.textContent = question;
    prompt.appendChild(questionLine);
  }
}

function renderOptions() {
  const options = app.session.current.options;
  byId('options').classList.toggle('hidden', isWriteMode(app.session.current.item.mode));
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
  if (!chosen) return;                         // e.g. key "4" when there are only 3 cards (or a ✍️ card)

  current.answered = true;
  const isCorrect = chosen.isCorrect;

  // Colour the answer cards
  document.querySelectorAll('#options .option').forEach((button, i) => {
    button.disabled = true;
    if (current.options[i].isCorrect) {
      button.classList.add('correct');
    } else if (i === index) {
      button.classList.add('wrong');
    }
  });

  await completeAnswer(isCorrect, scheduleText => {
    renderFeedback(isCorrect, chosen, current.item, scheduleText);
  });
}

// After an answer (a card chosen, or ✍️ "Check"): score, repeat, next format, show, save.
// showResult(scheduleText) draws the feedback box.
async function completeAnswer(isCorrect, showResult) {
  const session = app.session;
  const current = session.current;
  const item = current.item;
  const word = item.word;
  const mode = item.mode;
  const secondsTaken = (Date.now() - current.startTime) / 1000;
  const isFirstTry = !item.isRepeat;

  // 1. Score – only the FIRST try of each card counts (not the repeat after a mistake)
  const isLastStep = (item.step === item.modes.length - 1);
  let scheduleText = '';
  let scheduledNow = false;
  if (isFirstTry) {
    session.answered = session.answered + 1;
    if (isCorrect) {
      session.correct = session.correct + 1;
    }
    const result = getWordResult(session, word);
    if (isWriteMode(mode)) {
      const boxes = item.writeCount || 1;
      result.qualities.push(answerQuality(isCorrect, secondsTaken, WRITE_FAST_SECONDS * boxes, WRITE_SLOW_SECONDS * boxes));
    } else {
      result.qualities.push(answerQuality(isCorrect, secondsTaken));
    }

    if (session.isPractice) {
      scheduleText = 'Practice – review date not changed';
    } else if (isLastStep) {
      scheduledNow = scheduleWord(word, result);
      scheduleText = 'Next review: ' + describeInterval(word.interval);
    } else {
      scheduleText = 'Format ' + (item.step + 1) + ' of ' + item.modes.length
                   + ' done – this word comes back soon in another format';
    }
  }

  // 2. Wrong answer -> the same card (same synonym / antonym) comes back a little later
  if (!isCorrect) {
    const position = Math.min(REPEAT_GAP, session.queue.length);
    session.queue.splice(position, 0, Object.assign({}, item, { isRepeat: true }));
  }

  // 2b. Several formats -> the next format of this word comes after a few other cards
  if (isFirstTry && !isLastStep) {
    const position = Math.min(STEP_GAP, session.queue.length);
    session.queue.splice(position, 0, makeCard(word, item.modes, item.step + 1, session.links));
  }

  // 3. Show the answer (audio is played here, still inside the tap)
  renderCardFace();
  showResult(scheduleText);
  renderProgress();
  byId('btnNext').classList.remove('hidden');
  byId('btnNext').scrollIntoView({ behavior: 'smooth', block: 'nearest' });   // phone: bring Next into view
  if (shouldPlayAudio('answer', mode)) {
    playCardAudio(item);
  }

  // 4. Save on this device, then sync a few seconds later
  if (isFirstTry) {
    try {
      if (scheduledNow) {
        await vocabDb.saveWord(word);
      }
      // A new word counts once for the daily limit: on its first format only
      const countAsNewWord = current.wasNew && !session.isPractice && item.step === 0;
      await recordAnswer(isCorrect, countAsNewWord);
      renderStreakBadge();
      scheduleSync();
    } catch (error) {
      showToast('Could not save progress: ' + error.message);
    }
  }
}

// writeDetailHtml: only for ✍️ cards – what you typed, box by box (instead of "You chose …")
function renderFeedback(isCorrect, chosen, card, scheduleText, writeDetailHtml) {
  const word = card.word;
  let html;
  if (isCorrect) {
    html = '<div class="result good">✅ Correct!</div>';
  } else {
    html = '<div class="result bad">❌ Not quite</div>';
    if (writeDetailHtml === undefined) {
      html += '<div class="hint">' + escapeHtml(explainWrongChoice(chosen, card)) + '</div>';
    }
  }
  if (writeDetailHtml !== undefined) {
    html += writeDetailHtml;
  }

  // ≈ / ≠ cards: the pair you just practised
  let pairHtml = '';
  if (card.mode === 'syn') {
    pairHtml = '<div class="answer-pair">' + escapeHtml(card.prompt) + ' ≈ ' + escapeHtml(word.english) + '</div>';
  } else if (card.mode === 'ant') {
    pairHtml = '<div class="answer-pair">' + escapeHtml(word.english) + ' ≠ ' + escapeHtml(card.answer) + '</div>';
  }

  let vietnameseHtml = '';
  if (word.vietnamese) {
    vietnameseHtml = '<div class="answer-vietnamese">' + escapeHtml(word.vietnamese) + '</div>';
  }
  let exampleHtml = '';
  if (word.example) {
    exampleHtml = '<div class="answer-example">“' + escapeHtml(word.example) + '”</div>';
  }

  // All synonyms / antonyms of the word, on every card (you learn them while you study)
  const links = (app.session && app.session.links) || buildLinkIndex(app.words);
  const synonyms = linkedTexts(links.synonyms, word.english);
  const antonyms = linkedTexts(links.antonyms, word.english);
  let linksHtml = '';
  if (synonyms.length > 0) {
    linksHtml += '<div class="answer-links">≈ ' + escapeHtml(joinList(synonyms)) + '</div>';
  }
  if (antonyms.length > 0) {
    linksHtml += '<div class="answer-links">≠ ' + escapeHtml(joinList(antonyms)) + '</div>';
  }

  html += `
    <div class="answer">
      ${pairHtml}
      <div class="answer-english">${escapeHtml(word.english)} <span class="pos">${escapeHtml(word.pos)}</span></div>
      ${word.pronunciation ? '<div class="answer-ipa">' + escapeHtml(formatIpa(word.pronunciation)) + '</div>' : ''}
      ${vietnameseHtml}
      ${exampleHtml}
      ${linksHtml}
      <div class="hint">${escapeHtml(scheduleText)}</div>
    </div>`;

  const feedback = byId('feedback');
  feedback.innerHTML = html;
  feedback.classList.remove('hidden');
}

// What the wrong card you chose really is
function explainWrongChoice(chosen, card) {
  const word = card.word;
  if (chosen.kind === 'antonym') {
    return 'You chose “' + chosen.text + '” – that is the OPPOSITE of “' + word.english + '”.';
  }
  if (chosen.kind === 'synonym') {
    return 'You chose “' + chosen.text + '” – that has the SAME meaning as “' + word.english + '”, not the opposite.';
  }
  if (!chosen.word) {
    return 'You chose “' + chosen.text + '”.';
  }
  // EN → VI and 🎧 show Vietnamese answers: give the English word of the one you chose.
  // The other formats show English answers: give its Vietnamese meaning.
  const vietnameseAnswers = (card.mode === 'en-vi' || card.mode === 'listen-vi');
  const meaning = vietnameseAnswers ? chosen.word.english : chosen.word.vietnamese;
  if (!meaning) {
    return 'You chose “' + chosen.text + '”.';
  }
  return 'You chose “' + chosen.text + '” = ' + meaning;
}

/* ---------- ✍️ Writing cards: you TYPE the answer ----------
   write-en  : the Vietnamese is shown – type the English word
   write-syn : the word is shown – type 1, 2 or 3 words with the SAME meaning
   write-ant : the word is shown – type 1, 2 or 3 words with the OPPOSITE meaning
   Pass = everything you typed is in the word's list (≈ / ≠ lists count both ways,
   like the choosing cards). Upper/lower case, extra spaces and a leading "to " do not matter;
   spelling does. */

// The texts accepted on a ✍️ ≈ / ≠ card
function writeList(word, mode, links) {
  if (mode === 'write-syn') return linkedTexts(links.synonyms, word.english);
  if (mode === 'write-ant') return linkedTexts(links.antonyms, word.english);
  return [];
}

function countWords(text) {
  return normalizeText(text).split(' ').filter(part => part !== '').length;
}

// The small line under the big text on a ✍️ card
function writeQuestion(card) {
  if (card.mode === 'write-en') {
    const wordCount = countWords(card.word.english);
    return wordCount > 1 ? 'Write it in English (' + wordCount + ' words)' : 'Write it in English';
  }
  const links = (app.session && app.session.links) || buildLinkIndex(app.words);
  const listSize = writeList(card.word, card.mode, links).length;
  const count = card.writeCount || 1;
  let text = 'Write ' + count + (count === 1 ? ' word' : ' words');
  text += card.mode === 'write-syn' ? ' with the SAME meaning' : ' with the OPPOSITE meaning';
  if (listSize > count) {
    text += ' (your list has ' + listSize + ')';
  }
  return text;
}

// "  To Reduce. " -> "reduce"   ("’" and "'" are the same, a leading "to " is ignored)
function normalizeAnswer(text) {
  let answer = normalizeText(text)
    .replace(/[‘’`´]/g, "'")
    .replace(/^["“”'.,!?;:()\[\]]+/, '')
    .replace(/["“”'.,!?;:()\[\]]+$/, '')
    .trim();
  const withoutTo = answer.match(/^to\s+(.+)$/);
  if (withoutTo) {
    answer = withoutTo[1];
  }
  return answer;
}

// "realise / realize" -> both are accepted (and the full text too)
function answerVariants(text) {
  const variants = new Set([normalizeAnswer(text)]);
  if (String(text).includes('/')) {
    String(text).split('/').forEach(part => {
      const key = normalizeAnswer(part);
      if (key) variants.add(key);
    });
  }
  variants.delete('');
  return variants;
}

// How many letters differ (insert, delete, change): "reduse" -> "reduce" = 1
function editDistance(first, second) {
  const previousRow = [];
  for (let j = 0; j <= second.length; j++) {
    previousRow.push(j);
  }
  for (let i = 1; i <= first.length; i++) {
    const currentRow = [i];
    for (let j = 1; j <= second.length; j++) {
      const changeCost = first[i - 1] === second[j - 1] ? 0 : 1;
      const deleted = previousRow[j] + 1;
      const inserted = currentRow[j - 1] + 1;
      const changed = previousRow[j - 1] + changeCost;
      currentRow.push(Math.min(deleted, inserted, changed));
    }
    for (let j = 0; j <= second.length; j++) {
      previousRow[j] = currentRow[j];
    }
  }
  return previousRow[second.length];
}

// A spelling mistake, not another word: 1 letter off (2 for longer words)
function isCloseSpelling(typedKey, rightKey) {
  if (!typedKey || !rightKey || typedKey === rightKey) return false;
  const allowed = rightKey.length >= 7 ? 2 : 1;
  return rightKey.length >= 3 && editDistance(typedKey, rightKey) <= allowed;
}

function writeInputs() {
  return Array.from(document.querySelectorAll('#writeInputs input'));
}

// Draw the typing boxes for the current card (or hide them on a choosing card)
function renderWriteBox() {
  const box = byId('writeBox');
  if (!box) return;
  const current = app.session.current;
  const item = current.item;
  if (!isWriteMode(item.mode)) {
    box.classList.add('hidden');
    return;
  }
  box.classList.remove('hidden');
  const holder = byId('writeInputs');
  holder.innerHTML = '';
  const count = item.writeCount || 1;
  for (let i = 0; i < count; i++) {
    const input = document.createElement('input');
    input.type = 'text';
    input.autocomplete = 'off';
    input.spellcheck = false;                              // the browser must not fix your spelling
    input.setAttribute('autocorrect', 'off');              // iPhone: no auto-correct
    input.setAttribute('autocapitalize', 'none');
    input.setAttribute('enterkeyhint', i < count - 1 ? 'next' : 'done');
    if (item.mode === 'write-en') {
      input.placeholder = 'English';
    } else {
      input.placeholder = (item.mode === 'write-syn' ? '≈ Same meaning ' : '≠ Opposite ') + (count > 1 ? (i + 1) : '');
    }
    holder.appendChild(input);
  }
  byId('writeHint').textContent = '';
  byId('btnCheck').disabled = false;
  byId('btnDontKnow').disabled = false;
}

function focusFirstWriteBox() {
  const inputs = writeInputs();
  const current = app.session && app.session.current;
  if (inputs.length > 0 && current && isWriteMode(current.item.mode)) {
    inputs[0].focus({ preventScroll: true });
  }
}

// Enter in a box: go to the next empty box, or Check when all are filled
function handleWriteKeys(event) {
  if (event.key !== 'Enter') return;
  event.preventDefault();
  const current = app.session && app.session.current;
  if (!current) return;
  if (current.answered) {
    goNext();                                  // the key reached the (now locked) box: Enter = Next
    return;
  }
  const inputs = writeInputs();
  const index = inputs.indexOf(event.target);
  const nextEmpty = inputs.find((input, i) => i > index && input.value.trim() === '');
  if (nextEmpty) {
    nextEmpty.focus();
  } else {
    checkWriting(false);
  }
}

// ✍️ English: check the word you typed
function checkEnglishAnswer(word, typedText, links) {
  const typedKey = normalizeAnswer(typedText);
  const rightKeys = answerVariants(word.english);
  if (!typedKey) {
    return { isCorrect: false, tryAgain: '', items: [{ text: '', ok: false, note: 'empty', box: 0 }] };
  }
  if (rightKeys.has(typedKey)) {
    return { isCorrect: true, tryAgain: '', items: [{ text: typedText.trim(), ok: true, note: '', box: 0 }] };
  }

  // Also right, but not the word of this card: a synonym, or another word with the same Vietnamese
  const vietnameseKey = normalizeText(word.vietnamese);
  const isSynonym = linkedTexts(links.synonyms, word.english).some(text => answerVariants(text).has(typedKey));
  const sameMeaningWord = app.words.find(other =>
    other.id !== word.id && !other.deleted && answerVariants(other.english).has(typedKey)
    && vietnameseKey && normalizeText(other.vietnamese) === vietnameseKey);
  if (isSynonym || sameMeaningWord) {
    return {
      isCorrect: false,
      tryAgain: '“' + typedText.trim() + '” also has this meaning – but this card wants another word. Try again.',
      items: []
    };
  }

  // Wrong: say why if we can
  let note = '';
  const mainKey = normalizeAnswer(word.english);
  const isAntonym = linkedTexts(links.antonyms, word.english).some(text => answerVariants(text).has(typedKey));
  const otherWord = app.words.find(other => other.id !== word.id && !other.deleted && answerVariants(other.english).has(typedKey));
  if (isCloseSpelling(typedKey, mainKey)) {
    note = 'so close – check the spelling';
  } else if (isAntonym) {
    note = 'that is the OPPOSITE';
  } else if (otherWord && otherWord.vietnamese) {
    note = '“' + otherWord.english + '” = ' + otherWord.vietnamese;
  }
  return { isCorrect: false, tryAgain: '', items: [{ text: typedText.trim(), ok: false, note: note, box: 0 }] };
}

// ✍️ ≈ / ≠: every text you typed must be in the list, and you need enough different ones.
// You may also type several in one box, separated by commas.
function checkListAnswers(word, mode, typedTexts, count, links) {
  const accepted = writeList(word, mode, links);
  const otherList = (mode === 'write-syn') ? linkedTexts(links.antonyms, word.english)
                                           : linkedTexts(links.synonyms, word.english);
  const wordKeys = answerVariants(word.english);
  const usedTexts = new Set();                 // accepted texts already written (no point twice)
  const items = [];

  typedTexts.forEach((typedText, boxIndex) => {
    String(typedText).split(/[,;]/).forEach(part => {
      const text = part.trim();
      const key = normalizeAnswer(text);
      if (!key) return;                        // empty part
      const match = accepted.find(candidate => answerVariants(candidate).has(key));
      if (match && usedTexts.has(match)) {
        items.push({ text: text, ok: false, note: 'you wrote this one twice', box: boxIndex });
      } else if (match) {
        usedTexts.add(match);
        items.push({ text: text, ok: true, note: '', box: boxIndex });
      } else {
        let note = '';
        const closeMatch = accepted.find(candidate =>
          !usedTexts.has(candidate) && isCloseSpelling(key, normalizeAnswer(candidate)));
        if (wordKeys.has(key)) {
          note = 'that is the word itself';
        } else if (otherList.some(candidate => answerVariants(candidate).has(key))) {
          note = (mode === 'write-syn') ? 'that is the OPPOSITE' : 'that has the SAME meaning';
        } else if (closeMatch) {
          note = 'so close to “' + closeMatch + '” – check the spelling';
        } else {
          note = 'not in your list';
        }
        items.push({ text: text, ok: false, note: note, box: boxIndex });
      }
    });
  });

  // Not enough answers: show the missing ones as empty
  const missing = count - items.length;
  for (let i = 0; i < missing; i++) {
    items.push({ text: '', ok: false, note: 'empty', box: -1 });
  }
  const isCorrect = items.length >= count && items.every(item => item.ok) && usedTexts.size >= count;
  return { isCorrect: isCorrect, tryAgain: '', items: items };
}

// "Check" (giveUp = "I don't know")
function checkWriting(giveUp) {
  const session = app.session;
  if (!session || !session.current || session.current.answered) return;
  const current = session.current;
  const item = current.item;
  if (!isWriteMode(item.mode)) return;

  const inputs = writeInputs();
  const typedTexts = inputs.map(input => input.value);
  let check;
  if (item.mode === 'write-en') {
    check = checkEnglishAnswer(item.word, typedTexts[0] || '', session.links);
  } else {
    check = checkListAnswers(item.word, item.mode, typedTexts, item.writeCount || 1, session.links);
  }

  // Another right word, but not this card's word: no mistake – type again
  if (check.tryAgain && !giveUp) {
    byId('writeHint').textContent = '💡 ' + check.tryAgain;
    if (inputs[0]) {
      inputs[0].select();
      inputs[0].focus();
    }
    return;
  }
  if (giveUp) {
    check.isCorrect = false;
  }

  current.answered = true;
  // Leave the box: the next Enter means "Next", and the phone keyboard closes
  if (document.activeElement && document.activeElement.closest && document.activeElement.closest('#writeBox')) {
    document.activeElement.blur();
  }
  // Colour the boxes: green = all right, red = something wrong (empty boxes red only if you failed)
  inputs.forEach((input, boxIndex) => {
    const boxItems = check.items.filter(entry => entry.box === boxIndex);
    const boxIsEmpty = input.value.trim() === '';
    input.disabled = true;
    if (boxItems.length > 0 && boxItems.every(entry => entry.ok)) {
      input.classList.add('ok');
    } else if (!boxIsEmpty || !check.isCorrect) {
      input.classList.add('bad');
    }
  });
  byId('btnCheck').disabled = true;
  byId('btnDontKnow').disabled = true;
  byId('writeHint').textContent = '';

  const detailHtml = writeDetailHtml(check, giveUp);
  completeAnswer(check.isCorrect, scheduleText => {
    renderFeedback(check.isCorrect, null, item, scheduleText, detailHtml);
  });
}

// What you typed, one line per answer: ✔ decrease / ✘ increase – that is the OPPOSITE
function writeDetailHtml(check, giveUp) {
  const lines = check.items
    .filter(entry => !(giveUp && entry.text === ''))
    .map(entry => {
      const shown = entry.text === '' ? '(empty)' : '“' + entry.text + '”';
      let line = (entry.ok ? '✔ ' : '✘ ') + escapeHtml(shown);
      if (entry.note && entry.note !== 'empty') {
        line += ' <span class="muted">– ' + escapeHtml(entry.note) + '</span>';
      }
      return '<li class="' + (entry.ok ? 'ok' : 'bad') + '">' + line + '</li>';
    });
  let html = '';
  if (giveUp) {
    html += '<div class="hint">You chose “I don’t know” – here is the answer.</div>';
  }
  if (lines.length > 0) {
    html += '<ul class="write-results">' + lines.join('') + '</ul>';
  }
  return html;
}

function bindWriteEvents() {
  const box = byId('writeBox');
  if (!box) return;                            // an older cached index.html
  box.addEventListener('submit', event => {
    event.preventDefault();                    // phone "Go" key
    checkWriting(false);
  });
  byId('writeInputs').addEventListener('keydown', handleWriteKeys);
  byId('btnDontKnow').addEventListener('click', () => checkWriting(true));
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
  playCardAudio(current.item);
}

function finishSession() {
  const session = app.session;
  stopAudio();
  app.session = null;
  saveUnfinishedWords(session);            // normally nothing left – just to be safe

  let percent = 0;
  if (session.answered > 0) {
    percent = Math.round(100 * session.correct / session.answered);
  }
  let text = 'You studied ' + session.wordCount + ' word(s)';
  if (session.answered !== session.wordCount) {
    text += ' in ' + session.answered + ' cards';           // "All formats": several cards per word
  }
  text += ': ' + session.correct + ' correct on the first try (' + percent + '%).';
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
  app.form = { editingId: null, imageBlob: null, audioBlob: null, audioSource: '', imageChanged: false, audioChanged: false };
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
  app.form = {
    editingId: id, imageBlob: word.image, audioBlob: word.audio, audioSource: word.audioSource,
    imageChanged: false, audioChanged: false
  };
  byId('fEnglish').value = word.english;
  byId('fPos').value = word.pos;
  byId('fTopic').value = word.topic;
  byId('fVietnamese').value = word.vietnamese;
  byId('fExample').value = word.example;
  setFieldValue('fPronunciation', word.pronunciation);
  setFieldValue('fSynonyms', word.synonyms);
  setFieldValue('fAntonyms', word.antonyms);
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
  const editingId = app.form.editingId;
  const editedWord = editingId ? app.words.find(item => item.id === editingId) : null;

  // A field missing from the page (an older cached index.html) keeps the value the word already has
  function formOrKept(fieldId, propertyName) {
    if (byId(fieldId)) return fieldValue(fieldId);
    return editedWord ? editedWord[propertyName] : '';
  }
  const pronunciation = formOrKept('fPronunciation', 'pronunciation').trim();
  // A synonym / antonym that is the word itself makes no sense: drop it
  const synonyms = cleanList(removeText(splitList(formOrKept('fSynonyms', 'synonyms')), english));
  const antonyms = cleanList(removeText(splitList(formOrKept('fAntonyms', 'antonyms')), english));

  // Vietnamese is needed for EN ↔ VI and 🎧 cards; a word with only ≈ / ≠ is OK too
  if (!english || (!vietnamese && !synonyms && !antonyms)) {
    showToast('Please fill in English and Vietnamese (or at least one synonym / antonym)');
    return;
  }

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
  const oldEnglish = word.english;
  word.english = english;
  word.vietnamese = vietnamese;
  word.pos = pos;
  word.topic = byId('fTopic').value.trim();
  word.example = byId('fExample').value.trim();
  word.pronunciation = pronunciation;
  word.synonyms = synonyms;
  word.antonyms = antonyms;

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
    word.audioSource = word.audio ? 'own' : '';
  } else if (word.audioSource === 'tts' && normalizeText(oldEnglish) !== normalizeText(english)) {
    // The English changed: the audio made for the old text is wrong now – a new one is made below
    await queueMediaDelete(word.audioPath);
    word.audio = null;
    word.audioPath = '';
    word.audioSource = '';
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
  // No audio yet: ask the voice service for an MP3 (in the background; needs sign-in)
  if (typeof queueSpeech === 'function') {
    queueSpeech([word]);
  }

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

// Put text where the cursor is in an input (used by the IPA symbol buttons)
function insertAtCursor(input, text) {
  if (!input) return;
  const start = input.selectionStart === null ? input.value.length : input.selectionStart;
  const end = input.selectionEnd === null ? input.value.length : input.selectionEnd;
  input.value = input.value.slice(0, start) + text + input.value.slice(end);
  input.focus();
  input.setSelectionRange(start + text.length, start + text.length);
}

// ['reduce', 'decrease'] without 'Reduce' -> ['decrease']
function removeText(items, text) {
  const key = normalizeText(text);
  return items.filter(item => normalizeText(item) !== key);
}

/* ---------- Add many synonyms / antonyms at once ----------
   One line per word:   word [: Vietnamese] = synonyms != antonyms
     reduce = cut down on, decrease != increase
     harmful /ˈhɑːmfəl/ : có hại = damaging, detrimental != beneficial
   Pronunciation /…/ and Vietnamese (after a colon) are optional.
   "=" and "!=" (also ≠ or <>) can come in any order; both are optional, but one is needed. */

function parseBulkLine(line) {
  // "reduce = a, b != c" -> ['reduce ', '=', ' a, b ', '!=', ' c']
  const parts = line.split(/(!=|≠|<>|=)/);
  let head = parts[0];
  const synonyms = [];
  const antonyms = [];
  for (let i = 1; i < parts.length; i = i + 2) {
    const separator = parts[i];
    const items = splitList(parts[i + 1]);
    if (separator === '=') {
      synonyms.push(...items);
    } else {
      antonyms.push(...items);
    }
  }

  // Optional pronunciation /…/ or […] – taken out first, because it may contain ":" (e.g. /ˈhɑ:mfəl/)
  let pronunciation = '';
  const ipaMatch = head.match(/\/[^\/]+\/|\[[^\]]+\]/);
  if (ipaMatch) {
    pronunciation = ipaMatch[0];
    head = head.slice(0, ipaMatch.index) + ' ' + head.slice(ipaMatch.index + ipaMatch[0].length);
  }

  // Optional Vietnamese after a colon: "harmful : có hại"
  let vietnamese = '';
  const colonIndex = head.indexOf(':');
  if (colonIndex >= 0) {
    vietnamese = head.slice(colonIndex + 1).trim();
    head = head.slice(0, colonIndex);
  }
  const english = head.trim().replace(/\s+/g, ' ');

  if (!english) {
    return { error: 'no word before "=" or "!="' };
  }
  if (parts.length === 1) {
    return { error: 'no "=" (synonyms) or "!=" (antonyms)' };
  }
  return {
    english: english,
    vietnamese: vietnamese,
    pronunciation: pronunciation,
    synonyms: removeText(synonyms, english),
    antonyms: removeText(antonyms, english)
  };
}

async function bulkAddLinks() {
  const lines = fieldValue('bulkText').split('\n');
  const topic = fieldValue('bulkTopic').trim();
  const changedWords = [];
  const createdWords = [];
  const errors = [];

  lines.forEach((line, lineIndex) => {
    if (!line.trim()) return;                              // empty line
    const parsed = parseBulkLine(line);
    if (parsed.error) {
      errors.push('Line ' + (lineIndex + 1) + ': ' + parsed.error);
      return;
    }

    // The word you already have (the oldest one if the same English is there twice) …
    const key = normalizeText(parsed.english);
    let word = app.words
      .filter(item => normalizeText(item.english) === key)
      .sort((a, b) => a.createdAt - b.createdAt)[0];
    // … or a new word (Vietnamese can be added later in Word list)
    if (!word) {
      word = normalizeWordRecord({
        id: makeId(), createdAt: Date.now() + createdWords.length, english: parsed.english, topic: topic
      });
      app.words.push(word);
      createdWords.push(word);
    }

    // Add to the lists (no duplicates); keep a Vietnamese meaning you already have
    word.synonyms = cleanList(word.synonyms + ',' + parsed.synonyms.join(','));
    word.antonyms = cleanList(word.antonyms + ',' + parsed.antonyms.join(','));
    if (parsed.vietnamese && !word.vietnamese) {
      word.vietnamese = parsed.vietnamese;
    }
    if (parsed.pronunciation && !word.pronunciation) {
      word.pronunciation = parsed.pronunciation;
    }
    markChanged(word);
    if (!changedWords.includes(word)) {
      changedWords.push(word);
    }
  });

  try {
    await vocabDb.saveManyWords(changedWords);
  } catch (error) {
    showToast('Could not save: ' + error.message);
    return;
  }
  if (changedWords.length > 0) {
    scheduleSync();
  }
  if (typeof queueSpeech === 'function') {
    queueSpeech(createdWords);                           // audio files for the new words
  }

  // Result message
  const updatedCount = changedWords.length - createdWords.length;
  let message = '✔ ' + updatedCount + ' word(s) updated, ' + createdWords.length + ' new word(s) added.';
  const withoutVietnamese = createdWords.filter(word => !word.vietnamese).map(word => word.english);
  if (withoutVietnamese.length > 0) {
    message += ' No Vietnamese yet (only ≈ / ≠ cards until you add it in Word list ✏️): '
             + withoutVietnamese.join(', ') + '.';
  }
  if (errors.length > 0) {
    message += ' ⚠ ' + errors.join(' · ');
  }
  const resultBox = byId('bulkResult');
  if (resultBox) {
    resultBox.textContent = message;
  }
  if (errors.length === 0) {
    setFieldValue('bulkText', '');                        // all lines done
  }
  showToast(errors.length === 0 ? 'Saved ✔' : 'Saved – some lines need fixing');
  renderTopicSuggestions();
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
  const editedWord = app.form.editingId ? app.words.find(item => item.id === app.form.editingId) : null;
  const canCreateAudio = typeof speechRunsAutomatically === 'function' && speechRunsAutomatically();
  let text;
  if (audioBlob && app.form.audioSource === 'tts') {
    text = '✔ Audio made automatically (' + Math.max(1, Math.round(audioBlob.size / 1024)) + ' KB). '
         + 'Record or choose a file to use your own instead.';
  } else if (audioBlob) {
    text = '✔ Your audio is attached (' + Math.max(1, Math.round(audioBlob.size / 1024)) + ' KB)';
  } else if (!app.form.audioChanged && editedWord && editedWord.audioPath) {
    text = '⏳ The audio file is in the cloud – downloading…';
  } else if (canCreateAudio) {
    text = 'No audio yet – a real audio file will be made automatically when you save.';
  } else {
    text = 'No audio file – the browser voice will read the English word (Settings → Audio files makes real ones).';
  }
  byId('audioStatus').textContent = text;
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

function getFilteredWords(links) {
  const search = normalizeText(byId('searchBox').value);
  const posFilter = byId('listPos').value;
  const topicFilter = byId('listTopic').value;
  const sortBy = byId('listSort').value;

  const words = app.words.filter(word => {
    if (posFilter && word.pos !== posFilter) return false;
    if (!matchesTopic(word, topicFilter)) return false;
    if (!search) return true;
    if (normalizeText(word.english).includes(search) || normalizeText(word.vietnamese).includes(search)) {
      return true;
    }
    // also find a word by one of its synonyms / antonyms ("cut down on" finds "reduce")
    const linked = linkedKeys(links.synonyms, word.english).concat(linkedKeys(links.antonyms, word.english));
    return linked.some(key => key.includes(search));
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

  const links = buildLinkIndex(app.words);
  const words = getFilteredWords(links);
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
    let ipaHtml = '';
    if (word.pronunciation) {
      ipaHtml = '<span class="ipa">' + escapeHtml(formatIpa(word.pronunciation)) + '</span>';
    }
    let vietnameseHtml = escapeHtml(word.vietnamese);
    if (!word.vietnamese) {
      vietnameseHtml = '<span class="muted">(no Vietnamese yet – ✏️ to add)</span>';
    }
    // Synonyms / antonyms, both ways (also the ones other words list for this word)
    const synonyms = linkedTexts(links.synonyms, word.english);
    const antonyms = linkedTexts(links.antonyms, word.english);
    let linksHtml = '';
    if (synonyms.length > 0) {
      linksHtml += '<div class="word-links">≈ ' + escapeHtml(joinList(synonyms)) + '</div>';
    }
    if (antonyms.length > 0) {
      linksHtml += '<div class="word-links">≠ ' + escapeHtml(joinList(antonyms)) + '</div>';
    }
    return `
      <div class="word-row" data-id="${escapeHtml(word.id)}">
        ${thumbnail}
        <div class="word-main">
          <div><strong>${escapeHtml(word.english)}</strong> ${ipaHtml} <span class="pos">${escapeHtml(word.pos)}</span> ${topicTag}</div>
          <div class="word-vi">${vietnameseHtml}</div>
          ${linksHtml}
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
  renderAccountPanel();                   // also draws the "Audio files" panel (cloud.js)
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
      if (!word.english || word.deleted) return;          // a word may have no Vietnamese (only ≈ / ≠)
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

    // 3. Settings (but keep what belongs to this device: its voice, and the audio-file settings)
    if (backup.settings) {
      const thisDevice = {
        voiceName: app.settings.voiceName,
        speechHere: app.settings.speechHere,
        kokoroReady: app.settings.kokoroReady
      };
      app.settings = upgradeSettings(Object.assign({}, DEFAULT_SETTINGS, backup.settings, thisDevice));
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
  // ✍️ typing in a box: "1" or "r" is a letter of your answer, not a shortcut
  const target = event.target;
  if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) return;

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
      renderDashboard();                  // the hint shows how many cards this format makes
    });
  });
  byId('studyTopic').addEventListener('change', () => {
    app.settings.studyTopic = byId('studyTopic').value;
    saveSettings();
    renderDashboard();
  });
  const writeCountSelect = byId('writeCount');            // checked: an older cached index.html has no select
  if (writeCountSelect) {
    writeCountSelect.addEventListener('change', () => {
      app.settings.writeCount = Number(writeCountSelect.value);
      saveSettings();
    });
  }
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
  bindWriteEvents();
  byId('btnQuit').addEventListener('click', () => {
    showView('learn');
    showToast('Progress saved');
    syncNow();
  });
  byId('btnSummaryBack').addEventListener('click', () => showView('learn'));
  document.addEventListener('keydown', handleStudyKeys);
  // iPhone / iPad: the first taps unlock sound (see unlockAudio)
  document.addEventListener('touchend', unlockAudio, { capture: true, passive: true });
  document.addEventListener('click', unlockAudio, { capture: true });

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
    app.form.audioSource = 'own';
    app.form.audioChanged = true;
    updateAudioStatus();
    playAudioBlob(app.form.audioBlob);
  });
  byId('btnRecord').addEventListener('click', toggleRecording);
  // Add many synonyms / antonyms (checked: an older cached index.html may not have it yet)
  const bulkButton = byId('btnBulkAdd');
  if (bulkButton) {
    bulkButton.addEventListener('click', bulkAddLinks);
  }
  // IPA symbol buttons: insert the symbol where the cursor is
  const ipaKeys = byId('ipaKeys');
  if (ipaKeys) {
    ipaKeys.addEventListener('click', event => {
      const key = event.target.closest('button[data-ipa]');
      if (key) {
        insertAtCursor(byId('fPronunciation'), key.dataset.ipa);
      }
    });
  }
  byId('btnPlayFormAudio').addEventListener('click', playFormAudio);
  byId('btnRemoveAudio').addEventListener('click', () => {
    app.form.audioBlob = null;
    app.form.audioSource = '';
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
    app.settings = upgradeSettings(Object.assign({}, DEFAULT_SETTINGS, savedSettings || {}));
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
