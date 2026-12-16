'use strict';

/* ==========================================================================
   CLOUD SYNC – Supabase with plain fetch() (no library)
     • Auth     : sign in with email + password, refresh the login token
     • Database : tables vocab_words and vocab_history (supabase-setup.sql)
     • Storage  : private bucket "vocab-media" for images and audio
   One sync = 1) download what changed on the server (pull)
              2) upload what changed here: files first, then rows (push)
   The newest change wins (updated_at) – on this device and on the server.
   ========================================================================== */

const MEDIA_BUCKET = 'vocab-media';
const SYNC_DELAY_MS = 4000;              // sync 4 s after the last change
const PULL_OVERLAP_MS = 2 * 60 * 1000;   // re-read the last 2 minutes every time (protects against timing gaps)
const PAGE_SIZE = 1000;                  // rows per download request (Supabase default limit)
const PUSH_BATCH_SIZE = 200;             // rows per upload request
const MEDIA_PREFETCH_COUNT = 3;          // while studying, download media for the next 3 cards
const MEDIA_PARALLEL_DOWNLOADS = 4;

const cloud = {
  session: null,       // { accessToken, refreshToken, expiresAt, userId, email }
  refreshing: null,    // the running token refresh, so it only runs once at a time
  lastSyncAt: 0,
  status: 'idle',      // idle | syncing | ok | offline | error | media
  detail: ''           // error message, or download progress like "12/340"
};

let syncTimer = null;
let syncRunning = false;
let syncRequestedAgain = false;
let mediaDownloadRunning = false;
const mediaDownloads = new Map();        // word id -> running download (no double downloads)
const failedMediaPaths = new Set();      // files missing on the server – do not try them again

/* ---------- Basics ---------- */

function isCloudConfigured() {
  return typeof SUPABASE_URL === 'string' && /^https?:\/\/\S+$/.test(SUPABASE_URL.trim())
    && typeof SUPABASE_KEY === 'string' && SUPABASE_KEY.trim().length > 20;
}

function cloudUrl(path) {
  return SUPABASE_URL.trim().replace(/\/+$/, '') + path;
}

// Turn a failed HTTP response into a readable Error
async function responseError(response) {
  let message = response.status + ' ' + response.statusText;
  let code = '';
  try {
    const body = await response.json();
    message = body.msg || body.message || body.error_description || body.error || message;
    code = String(body.error_code || body.statusCode || body.code || '');
  } catch (ignore) {
    // the answer was not JSON – keep the status text
  }
  const error = new Error(message);
  error.status = response.status;
  error.code = code;
  return error;
}

/* ---------- Auth (sign in, keep the login fresh, sign out) ---------- */

async function signIn(email, password) {
  const response = await fetch(cloudUrl('/auth/v1/token?grant_type=password'), {
    method: 'POST',
    headers: { 'apikey': SUPABASE_KEY.trim(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: email, password: password })
  });
  if (!response.ok) {
    throw await responseError(response);
  }
  await saveSession(await response.json());
}

async function saveSession(data) {
  const oldSession = cloud.session || {};
  cloud.session = {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    // our own clock + expires_in, so a wrong clock on the phone does not matter
    expiresAt: Date.now() + (Number(data.expires_in) || 3600) * 1000,
    userId: data.user ? data.user.id : oldSession.userId,
    email: data.user ? data.user.email : oldSession.email
  };
  await vocabDb.saveMeta('session', cloud.session);
}

async function clearSession() {
  cloud.session = null;
  await vocabDb.saveMeta('session', null);
}

async function refreshSession() {
  const response = await fetch(cloudUrl('/auth/v1/token?grant_type=refresh_token'), {
    method: 'POST',
    headers: { 'apikey': SUPABASE_KEY.trim(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ refresh_token: cloud.session.refreshToken })
  });
  if (!response.ok) {
    const error = await responseError(response);
    if (response.status === 400 || response.status === 401) {
      // The login expired or was revoked: the user has to sign in again
      await clearSession();
      error.signedOut = true;
    }
    throw error;
  }
  await saveSession(await response.json());
}

// A valid access token. It is refreshed 60 s before it expires.
async function getAccessToken(forceRefresh) {
  if (!cloud.session) {
    const error = new Error('Not signed in');
    error.signedOut = true;
    throw error;
  }
  const expiresSoon = Date.now() > cloud.session.expiresAt - 60000;
  if (forceRefresh || expiresSoon) {
    if (!cloud.refreshing) {
      cloud.refreshing = refreshSession().finally(() => {
        cloud.refreshing = null;
      });
    }
    await cloud.refreshing;
  }
  return cloud.session.accessToken;
}

async function signOut() {
  if (cloud.session) {
    try {
      await sendWithToken('/auth/v1/logout', { method: 'POST' }, cloud.session.accessToken);
    } catch (ignore) {
      // offline – the token simply expires by itself
    }
  }
  await clearSession();
  // The next sign-in downloads everything again
  await vocabDb.saveMeta('pullCursorWords', 0);
  await vocabDb.saveMeta('pullCursorHistory', 0);
}

/* ---------- Requests as the signed-in user ---------- */

function sendWithToken(path, options, token) {
  const headers = Object.assign({}, options.headers);
  headers['apikey'] = SUPABASE_KEY.trim();           // publishable key: ONLY in this header
  headers['Authorization'] = 'Bearer ' + token;       // the signed-in user
  return fetch(cloudUrl(path), { method: options.method || 'GET', headers: headers, body: options.body });
}

async function looksLikeExpiredToken(response) {
  if (response.status === 401) return true;
  if (response.status !== 400) return false;
  const text = await response.clone().text();       // Storage answers an expired token with 400 "InvalidJWT"
  return /invalid ?jwt|jwt expired|"exp" claim/i.test(text);
}

async function cloudFetch(path, options) {
  const request = options || {};
  let response = await sendWithToken(path, request, await getAccessToken(false));
  if (await looksLikeExpiredToken(response)) {
    // The token was refused (for example it expired early): refresh once and try again
    response = await sendWithToken(path, request, await getAccessToken(true));
  }
  if (!response.ok) {
    throw await responseError(response);
  }
  return response;
}

async function restSelect(table, query) {
  const response = await cloudFetch('/rest/v1/' + table + '?' + query, { headers: { 'Accept': 'application/json' } });
  return response.json();
}

// Insert or update rows (PostgREST "upsert")
async function restUpsert(table, rows, conflictColumns) {
  if (rows.length === 0) return;
  await cloudFetch('/rest/v1/' + table + '?on_conflict=' + conflictColumns, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Prefer': 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify(rows)
  });
}

function encodeStoragePath(path) {
  return path.split('/').map(encodeURIComponent).join('/');
}

async function uploadFile(path, blob) {
  const contentType = (blob.type || 'application/octet-stream').split(';')[0];
  await cloudFetch('/storage/v1/object/' + MEDIA_BUCKET + '/' + encodeStoragePath(path), {
    method: 'POST',
    headers: { 'Content-Type': contentType, 'x-upsert': 'true' },
    body: blob
  });
}

async function downloadFile(path) {
  const response = await cloudFetch('/storage/v1/object/authenticated/' + MEDIA_BUCKET + '/' + encodeStoragePath(path));
  return response.blob();
}

async function deleteFiles(paths) {
  await cloudFetch('/storage/v1/object/' + MEDIA_BUCKET, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prefixes: paths })
  });
}

/* ---------- Words: local record <-> database row ---------- */

function wordToRow(word) {
  return {
    id: word.id,
    user_id: cloud.session.userId,
    english: word.english,
    vietnamese: word.vietnamese,
    pos: word.pos,
    topic: word.topic,
    example: word.example,
    pronunciation: word.pronunciation,
    synonyms: word.synonyms,
    antonyms: word.antonyms,
    image_path: word.imagePath,
    audio_path: word.audioPath,
    created_at: word.createdAt,
    reps: word.reps,
    ease: word.ease,
    interval_days: word.interval,
    due: word.due,
    lapses: word.lapses,
    last_review: word.lastReview,
    deleted: word.deleted,
    updated_at: word.updatedAt
  };
}

function rowToWord(row) {
  return {
    id: row.id,
    english: row.english,
    vietnamese: row.vietnamese,
    pos: row.pos,
    topic: row.topic || '',
    example: row.example || '',
    pronunciation: row.pronunciation || '',
    synonyms: row.synonyms || '',
    antonyms: row.antonyms || '',
    imagePath: row.image_path || '',
    audioPath: row.audio_path || '',
    audioSource: audioSourceFromPath(row.audio_path || ''),
    createdAt: Number(row.created_at),
    reps: Number(row.reps),
    ease: Number(row.ease),
    interval: Number(row.interval_days),
    due: row.due,
    lapses: Number(row.lapses),
    lastReview: row.last_review || '',
    deleted: Boolean(row.deleted),
    updatedAt: Number(row.updated_at)
  };
}

// "2026-12-10T03:15:00.123456+00:00" -> milliseconds (JavaScript only reads 3 decimals)
function parseServerTime(text) {
  const milliseconds = Date.parse(String(text).replace(/(\.\d{3})\d+/, '$1'));
  return Number.isFinite(milliseconds) ? milliseconds : 0;
}

// Query for "rows changed since the last sync", one page at a time
function changedSinceQuery(cursorMs, offset, order) {
  const since = new Date(Math.max(0, cursorMs - PULL_OVERLAP_MS)).toISOString();
  return 'select=*'
    + '&server_updated_at=gte.' + encodeURIComponent(since)
    + '&order=' + order
    + '&limit=' + PAGE_SIZE
    + '&offset=' + offset;
}

/* ---------- Pull: download changes ---------- */

// Put one downloaded word into the local data (the newest version wins)
function mergeRemoteWord(remote, localById) {
  const local = localById.get(remote.id);
  if (local && local.updatedAt >= remote.updatedAt) {
    return {};                                   // this device already has the same or a newer version
  }
  if (remote.deleted) {
    if (!local) return {};
    app.words = app.words.filter(word => word.id !== remote.id);
    app.tombstones = app.tombstones.filter(word => word.id !== remote.id);
    localById.delete(remote.id);
    return { deleteId: remote.id };
  }
  if (local) {
    // Keep the image/audio already on this device when the file did not change
    const image = (local.imagePath === remote.imagePath) ? local.image : null;
    const audio = (local.audioPath === remote.audioPath) ? local.audio : null;
    const wasDeletedHere = local.deleted;
    Object.assign(local, remote, { image: image, audio: audio, dirty: false });
    if (wasDeletedHere) {                        // deleted here, but changed later on another device
      app.tombstones = app.tombstones.filter(word => word !== local);
      app.words.push(local);
    }
    return { save: local };
  }
  const record = normalizeWordRecord(Object.assign({}, remote, { image: null, audio: null, dirty: false }));
  app.words.push(record);
  localById.set(record.id, record);
  return { save: record };
}

async function pullWords() {
  const cursorMs = (await vocabDb.getMeta('pullCursorWords')) || 0;
  const localById = new Map();
  app.words.concat(app.tombstones).forEach(word => localById.set(word.id, word));
  let newestMs = cursorMs;
  let offset = 0;
  let changedCount = 0;

  while (true) {
    const rows = await restSelect('vocab_words', changedSinceQuery(cursorMs, offset, 'server_updated_at.asc,id.asc'));
    const toSave = [];
    const toDelete = [];
    rows.forEach(row => {
      const result = mergeRemoteWord(rowToWord(row), localById);
      if (result.save) toSave.push(result.save);
      if (result.deleteId) toDelete.push(result.deleteId);
      newestMs = Math.max(newestMs, parseServerTime(row.server_updated_at));
    });
    await vocabDb.saveManyWords(toSave);
    await vocabDb.deleteManyWords(toDelete);
    changedCount = changedCount + toSave.length + toDelete.length;
    if (rows.length < PAGE_SIZE) break;
    offset = offset + PAGE_SIZE;
  }
  await vocabDb.saveMeta('pullCursorWords', newestMs);
  return changedCount;
}

async function pullHistory() {
  const cursorMs = (await vocabDb.getMeta('pullCursorHistory')) || 0;
  let newestMs = cursorMs;
  let offset = 0;
  let changedCount = 0;

  while (true) {
    const order = 'server_updated_at.asc,day.asc,device_id.asc';
    const rows = await restSelect('vocab_history', changedSinceQuery(cursorMs, offset, order));
    const toSave = [];
    rows.forEach(row => {
      newestMs = Math.max(newestMs, parseServerTime(row.server_updated_at));
      const key = historyKey(row.day, row.device_id);
      const local = app.historyRows[key];
      const updatedAt = Number(row.updated_at);
      if (local && local.updatedAt >= updatedAt) return;
      const record = {
        key: key,
        day: row.day,
        deviceId: row.device_id,
        reviews: Number(row.reviews),
        correct: Number(row.correct),
        newWords: Number(row.new_words),
        updatedAt: updatedAt,
        dirty: false
      };
      app.historyRows[key] = record;
      toSave.push(record);
    });
    await vocabDb.saveHistoryRows(toSave);
    changedCount = changedCount + toSave.length;
    if (rows.length < PAGE_SIZE) break;
    offset = offset + PAGE_SIZE;
  }
  await vocabDb.saveMeta('pullCursorHistory', newestMs);
  rebuildHistoryTotals();
  return changedCount;
}

/* ---------- Push: upload changes ---------- */

// Delete replaced or removed files from Storage
async function pushMediaDeletes() {
  if (app.mediaDeletes.length === 0) return;
  const batch = app.mediaDeletes.slice(0, 1000);                // Storage deletes max 1000 files at once
  const userFolder = cloud.session.userId + '/';
  const ownFiles = batch.filter(path => path.startsWith(userFolder));
  if (ownFiles.length > 0) {
    await deleteFiles(ownFiles);
  }
  app.mediaDeletes = app.mediaDeletes.filter(path => !batch.includes(path));
  await vocabDb.saveMeta('mediaDeletes', app.mediaDeletes);
}

// Upload word.image or word.audio when it has no cloud path yet
async function uploadWordFile(word, kind) {
  const pathField = kind + 'Path';
  const blob = word[kind];
  if (!blob || word[pathField]) return;
  const extension = fileExtension(blob.type, kind === 'image' ? 'jpg' : 'mp3');
  // Audio made by the voice service is named "audio-tts-…", so every device can tell it from your own recording
  const fileKind = (kind === 'audio' && word.audioSource === 'tts') ? 'audio-tts' : kind;
  const path = cloud.session.userId + '/' + word.id + '/' + fileKind + '-' + Date.now() + '.' + extension;
  await uploadFile(path, blob);
  if (word[kind] === blob && !word[pathField]) {
    word[pathField] = path;
    await vocabDb.saveWord(word);              // remember the path even if the next step fails
  } else {
    queueMediaDelete(path);                    // the file was replaced while it was uploading
  }
}

async function pushWords() {
  const changedWords = app.words.concat(app.tombstones).filter(word => word.dirty);
  if (changedWords.length === 0) return;

  // 1. New images and audio first, so a row never points to a missing file
  for (const word of changedWords) {
    if (word.deleted) continue;
    await uploadWordFile(word, 'image');
    await uploadWordFile(word, 'audio');
  }

  // 2. Then the rows, in batches
  for (let start = 0; start < changedWords.length; start = start + PUSH_BATCH_SIZE) {
    const batch = changedWords.slice(start, start + PUSH_BATCH_SIZE);
    const sentVersions = batch.map(word => word.updatedAt);
    await restUpsert('vocab_words', batch.map(wordToRow), 'id');

    // 3. Mark as synced – unless the word changed again during the upload
    const toSave = [];
    const toForget = [];
    batch.forEach((word, index) => {
      if (word.updatedAt !== sentVersions[index]) return;
      word.dirty = false;
      if (word.deleted) {
        toForget.push(word.id);                // the server knows it is deleted: drop the marker here
      } else {
        toSave.push(word);
      }
    });
    await vocabDb.saveManyWords(toSave);
    await vocabDb.deleteManyWords(toForget);
    app.tombstones = app.tombstones.filter(word => !toForget.includes(word.id));
  }
}

async function pushHistory() {
  const changedRows = Object.values(app.historyRows).filter(row => row.dirty);
  if (changedRows.length === 0) return;
  const sentVersions = changedRows.map(row => row.updatedAt);
  const rows = changedRows.map(row => ({
    user_id: cloud.session.userId,
    day: row.day,
    device_id: row.deviceId,
    reviews: row.reviews,
    correct: row.correct,
    new_words: row.newWords,
    updated_at: row.updatedAt
  }));
  await restUpsert('vocab_history', rows, 'user_id,day,device_id');

  const toSave = [];
  changedRows.forEach((row, index) => {
    if (row.updatedAt === sentVersions[index]) {
      row.dirty = false;
      toSave.push(row);
    }
  });
  await vocabDb.saveHistoryRows(toSave);
}

/* ---------- Sync: when and how ---------- */

// Sync a few seconds after the last change (many quick changes = one sync)
function scheduleSync(delayMs) {
  renderSyncBadge();
  if (!isCloudConfigured() || !cloud.session) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(syncNow, delayMs === undefined ? SYNC_DELAY_MS : delayMs);
}

async function syncNow() {
  clearTimeout(syncTimer);
  if (!isCloudConfigured() || !cloud.session) return;
  if (syncRunning) {                       // already syncing: run once more when it ends
    syncRequestedAgain = true;
    return;
  }
  if (!navigator.onLine) {
    setSyncStatus('offline');
    return;
  }

  syncRunning = true;
  setSyncStatus('syncing');
  try {
    const downloadedWords = await pullWords();
    const downloadedHistory = await pullHistory();
    await pushMediaDeletes();
    await pushWords();
    await pushHistory();
    cloud.lastSyncAt = Date.now();
    await vocabDb.saveMeta('lastSyncAt', cloud.lastSyncAt);
    setSyncStatus('ok');
    if (downloadedWords + downloadedHistory > 0) {
      refreshCurrentView();
    }
    downloadMissingMedia();                // runs in the background
    if (app.settings.autoSpeech !== false) {
      queueSpeech(app.words.filter(wordNeedsSpeech));   // also in the background
    }
  } catch (error) {
    console.warn('Sync failed:', error);
    if (error.signedOut) {
      setSyncStatus('idle');
      renderCloudBanner();
      showToast('Please sign in again (Settings)');
    } else if (!navigator.onLine || error instanceof TypeError) {
      setSyncStatus('offline');            // fetch() throws a TypeError when there is no connection
    } else if (/synonyms|antonyms|pronunciation/i.test(error.message)) {
      // The app is new, but the database still has no synonyms / antonyms / pronunciation columns
      setSyncStatus('error', 'Run the update SQL in Supabase (SQL Editor), then press Sync now');
    } else {
      setSyncStatus('error', error.message);
    }
  } finally {
    syncRunning = false;
    if (syncRequestedAgain) {
      syncRequestedAgain = false;
      scheduleSync(500);
    }
  }
}

/* ---------- Images and audio from the cloud ---------- */

function needsMedia(word) {
  const imageMissing = word.imagePath && !word.image && !failedMediaPaths.has(word.imagePath);
  const audioMissing = word.audioPath && !word.audio && !failedMediaPaths.has(word.audioPath);
  return Boolean(imageMissing || audioMissing);
}

// Download a word's image/audio when this device does not have them yet.
// Resolves to true when something new arrived. Never throws.
function ensureMedia(word) {
  if (!cloud.session || !needsMedia(word)) return Promise.resolve(false);
  if (mediaDownloads.has(word.id)) return mediaDownloads.get(word.id);

  // Promise.resolve().then(...) starts the work after mediaDownloads.set() below
  const download = Promise.resolve().then(async () => {
    let changed = false;
    try {
      for (const kind of ['image', 'audio']) {
        const path = word[kind + 'Path'];
        if (!path || word[kind] || failedMediaPaths.has(path)) continue;
        try {
          const blob = await downloadFile(path);
          if (word[kind + 'Path'] === path && !word[kind]) {    // still the same file?
            word[kind] = blob;
            changed = true;
          }
        } catch (error) {
          const missing = error.status === 404 || error.code === '404' || /not.?found/i.test(error.message);
          if (missing) {
            failedMediaPaths.add(path);        // the file is gone – do not try again
          } else {
            console.warn('Media download failed:', error.message);
          }
        }
      }
      if (changed) {
        await vocabDb.saveWord(word);
      }
    } catch (error) {
      console.warn('Media download failed:', error);
    }
    return changed;
  }).finally(() => {
    mediaDownloads.delete(word.id);
  });

  mediaDownloads.set(word.id, download);
  return download;
}

// After a sync: download all missing images/audio, a few at a time
async function downloadMissingMedia() {
  if (mediaDownloadRunning || !cloud.session) return;
  const pending = app.words.filter(needsMedia);
  if (pending.length === 0) return;

  mediaDownloadRunning = true;
  const total = pending.length;
  let done = 0;
  const worker = async () => {
    while (pending.length > 0 && cloud.session && navigator.onLine) {
      const word = pending.shift();
      await ensureMedia(word);
      done = done + 1;
      if (cloud.status !== 'error' && cloud.status !== 'syncing') {
        setSyncStatus('media', done + '/' + total);
      }
    }
  };
  try {
    const workers = [];
    for (let i = 0; i < MEDIA_PARALLEL_DOWNLOADS; i++) {
      workers.push(worker());
    }
    await Promise.all(workers);
  } finally {
    mediaDownloadRunning = false;
    if (cloud.status === 'media') {
      setSyncStatus('ok');
    }
    if (isViewActive('list')) {
      renderWordList();
    }
    renderAudioHereInfo();
  }
}

/* ---------- Audio files made automatically ----------
   A word without audio gets a real audio file, saved as the word's audio; the normal
   sync uploads it for your other devices. Your own recordings are never replaced.
   Two ways to make it (Settings → Audio files):
     'local' : Kokoro (kokoro-js) runs in THIS browser – free, no account (tts-worker.js)
     'cloud' : the Edge Function "tts" asks Azure / Google (needs a key in Supabase)
   One word at a time. The free Azure tier allows 20 per minute, so it pauses between words. */

const SPEECH_GAP_MS = { azure: 3200, google: 400, kokoro: 0 };   // pause between two words
const SPEECH_BUSY_WAIT_MS = 60000;                     // "too many requests": wait 1 minute, then go on
const SPEECH_MAX_TEXT = 200;                           // longer text is not turned into audio
const KOKORO_VOICES = { uk: 'bf_emma', us: 'af_heart' };   // the best British / American Kokoro voices
const KOKORO_SPEED = 0.9;                              // a little slower than normal – easier for learners

const speech = {
  queue: [],          // ids of words waiting for audio
  running: false,
  done: 0,            // created in this run
  total: 0,
  error: '',          // why it stopped (shown in Settings)
  waitUntil: 0,       // > now while waiting after "too many requests"
  gapMs: SPEECH_GAP_MS,
  busyWaitMs: SPEECH_BUSY_WAIT_MS,
  testLibrary: ''     // tests only: a fake kokoro library on the same website
};

const kokoro = {
  worker: null,
  nextId: 1,
  pending: new Map(), // job id -> { resolve, reject }
  downloading: false, // true while the voice model downloads (first time)
  percent: 0
};

function wait(milliseconds) {
  return new Promise(resolve => setTimeout(resolve, milliseconds));
}

// "…/audio-tts-123.mp3" = made automatically, other paths = your own recording
function audioSourceFromPath(path) {
  if (!path) return '';
  return /\/audio-tts-[^\/]*$/.test(path) ? 'tts' : 'own';
}

// A word that has no audio at all (no file here, none in the cloud)
function wordNeedsSpeech(word) {
  return !word.deleted && Boolean(word.english) && word.english.length <= SPEECH_MAX_TEXT
         && !word.audio && !word.audioPath;
}

function speechEngine() {
  return app.settings.ttsEngine === 'cloud' ? 'cloud' : 'local';
}

// Phones are too small for the voice model: by default they only play the files the laptop made
function isPhoneOrTablet() {
  const appleTablet = navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent);
  return /iPhone|iPad|iPod|Android/i.test(navigator.userAgent) || appleTablet;
}

function speechAllowedHere() {
  if (app.settings.speechHere === true || app.settings.speechHere === false) {
    return app.settings.speechHere;
  }
  return !isPhoneOrTablet();
}

// Can this device make audio files right now?
function canCreateSpeechHere() {
  if (!speechAllowedHere()) return false;
  if (speechEngine() === 'cloud') return isCloudConfigured() && Boolean(cloud.session);
  return typeof Worker === 'function';
}

// Without asking you: only when the big voice model is already in this browser (or in the cloud mode)
function speechRunsAutomatically() {
  return canCreateSpeechHere() && (speechEngine() === 'cloud' || app.settings.kokoroReady === true);
}

/* --- Kokoro in this browser (tts-worker.js) --- */

function getKokoroWorker() {
  if (kokoro.worker) return kokoro.worker;
  let url = 'tts-worker.js';
  if (speech.testLibrary) {
    url = url + '?lib=' + encodeURIComponent(speech.testLibrary);
  }
  const worker = new Worker(url, { type: 'module' });
  worker.addEventListener('message', event => {
    const message = event.data;
    if (message.type === 'progress') {
      kokoro.downloading = true;
      kokoro.percent = message.percent;
      renderSpeechPanel();
    } else if (message.type === 'ready') {
      kokoro.downloading = false;
      if (app.settings.kokoroReady !== true) {
        app.settings.kokoroReady = true;     // the model is saved in this browser now
        saveSettings();
      }
    } else if (message.type === 'result' || message.type === 'error') {
      const job = kokoro.pending.get(message.id);
      kokoro.pending.delete(message.id);
      if (!job) return;
      if (message.type === 'result') {
        job.resolve(message.wav);
      } else {
        job.reject(new Error(message.message));
      }
    }
  });
  worker.addEventListener('error', event => {
    // the worker itself could not start (very old browser, or tts-worker.js missing)
    const error = new Error('WORKER: ' + (event.message || 'the voice worker could not start'));
    kokoro.pending.forEach(job => job.reject(error));
    kokoro.pending.clear();
    kokoro.worker = null;
    kokoro.downloading = false;
    event.preventDefault();
  });
  kokoro.worker = worker;
  return worker;
}

async function createLocalSpeech(text, accent) {
  const wav = await new Promise((resolve, reject) => {
    const id = kokoro.nextId;
    kokoro.nextId = kokoro.nextId + 1;
    kokoro.pending.set(id, { resolve: resolve, reject: reject });
    getKokoroWorker().postMessage({
      type: 'generate', id: id, text: text, voice: KOKORO_VOICES[accent], speed: KOKORO_SPEED
    });
  });
  return { blob: new Blob([wav], { type: 'audio/wav' }), provider: 'kokoro' };
}

/* --- Cloud: the Edge Function "tts" (Azure / Google) --- */

async function createCloudSpeech(text, accent) {
  const response = await cloudFetch('/functions/v1/tts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: text, accent: accent })
  });
  const blob = await response.blob();
  if (blob.size === 0) {
    throw new Error('the voice service sent an empty file');
  }
  return {
    blob: new Blob([blob], { type: 'audio/mpeg' }),
    provider: response.headers.get('X-TTS-Provider') || 'azure'
  };
}

function createSpeech(text, accent) {
  if (speechEngine() === 'cloud') {
    return createCloudSpeech(text, accent);
  }
  return createLocalSpeech(text, accent);
}

function explainSpeechError(error) {
  const message = String(error && error.message ? error.message : error);
  // Kokoro in this browser
  if (message.startsWith('LIBRARY:')) {
    return 'Could not load kokoro-js from cdn.jsdelivr.net – your network may block it. '
         + 'Try another network, or choose "Cloud" below.';
  }
  if (message.startsWith('MODEL:')) {
    return 'Could not download the voice model from huggingface.co – your network may block it. '
         + 'Try another network, or choose "Cloud" below.';
  }
  if (message.startsWith('WORKER:')) {
    return 'This browser cannot run the voice model – use a recent Chrome, Edge or Safari.';
  }
  // Cloud (Edge Function)
  if (error instanceof TypeError) {
    // offline – or the browser blocked the answer (CORS), e.g. when "Verify JWT" is still on
    return 'Could not reach the Edge Function "tts". If your internet works: check that the function exists '
         + 'and that "Verify JWT with legacy secret" is OFF. It tries again at the next sync.';
  }
  if (error.status === 404) {
    return 'The Edge Function "tts" is not there yet: create it in Supabase → Edge Functions (see the setup steps).';
  }
  if (error.status === 401) {
    return 'The Edge Function refused your login: open the function in Supabase and turn OFF "Verify JWT with legacy secret".';
  }
  return message;
}

// Add words to the queue (no duplicates) and start it.
// userAsked = you pressed "Create audio now": that may download the voice model the first time.
function queueSpeech(words, userAsked) {
  if (userAsked) {
    if (!canCreateSpeechHere()) return;
  } else if (!speechRunsAutomatically() || app.settings.autoSpeech === false) {
    return;                                        // automatic is off, or the voice model is not here yet
  }
  let added = 0;
  words.forEach(word => {
    if (wordNeedsSpeech(word) && !speech.queue.includes(word.id)) {
      speech.queue.push(word.id);
      added = added + 1;
    }
  });
  if (added > 0) {
    speech.error = '';
    speech.total = speech.total + added;
    renderSpeechPanel();
  }
  runSpeechQueue();
}

async function runSpeechQueue() {
  if (speech.running) return;
  speech.running = true;
  let createdCount = 0;
  try {
    while (speech.queue.length > 0 && canCreateSpeechHere()) {
      if (speechEngine() === 'cloud' && !navigator.onLine) break;
      const word = app.words.find(item => item.id === speech.queue[0]);
      if (!word || !wordNeedsSpeech(word)) {      // deleted, or it got audio meanwhile
        speech.queue.shift();
        speech.total = Math.max(0, speech.total - 1);
        continue;
      }
      const text = word.english;
      let result;
      try {
        result = await createSpeech(text, app.settings.ttsAccent === 'us' ? 'us' : 'uk');
      } catch (error) {
        if (error.status === 429) {                // the voice service is busy: wait, then the same word again
          speech.waitUntil = Date.now() + speech.busyWaitMs;
          renderSpeechPanel();
          await wait(speech.busyWaitMs);
          speech.waitUntil = 0;
          continue;
        }
        speech.error = explainSpeechError(error);
        console.warn('Creating audio failed:', error);
        break;                                     // stop; the words stay in the queue for the next try
      }
      // Save it – unless the word changed while we waited (other English, or you added your own audio)
      if (word.english === text && wordNeedsSpeech(word)) {
        word.audio = result.blob;
        word.audioSource = 'tts';
        markChanged(word);
        await vocabDb.saveWord(word);
        createdCount = createdCount + 1;
        speech.done = speech.done + 1;
      }
      speech.queue.shift();
      renderSpeechPanel();
      const gap = speech.gapMs[result.provider];
      if (speech.queue.length > 0 && gap) {
        await wait(gap);
      }
    }
  } finally {
    speech.running = false;
    kokoro.downloading = false;
    if (speech.queue.length === 0) {
      speech.done = 0;
      speech.total = 0;
    }
    if (createdCount > 0) {
      scheduleSync();                              // upload the new files for your other devices
      if (isViewActive('list')) renderWordList();
    }
    renderSpeechPanel();
  }
}

// Settings → "Audio files" (checked: an older cached index.html may not have the panel)
function renderSpeechPanel() {
  const info = byId('speechInfo');
  const button = byId('btnCreateSpeech');
  if (!info || !button) return;
  const engine = speechEngine();
  const missing = app.words.filter(wordNeedsSpeech).length;
  let text;
  if (!speechAllowedHere()) {
    text = 'Turned off on this device – your other device makes the files, this one plays them.';
  } else if (engine === 'cloud' && !(isCloudConfigured() && cloud.session)) {
    text = 'Sign in (Account & sync) to use the cloud voice.';
  } else if (speech.running && kokoro.downloading) {
    text = '⏳ Downloading the voice model (only the first time): ' + kokoro.percent + '%…';
  } else if (speech.running && speech.waitUntil > Date.now()) {
    text = '⏳ The voice service is busy – waiting a minute… (' + speech.done + ' / ' + speech.total + ' done)';
  } else if (speech.running) {
    text = '⏳ Creating audio: ' + speech.done + ' / ' + speech.total + '…';
  } else if (missing === 0) {
    text = '✔ Every word has an audio file.';
  } else {
    text = missing + ' word(s) have no audio file yet.';
    if (engine === 'local' && app.settings.kokoroReady !== true) {
      text += ' Press the button: the first time it downloads the voice model (about 100 MB).';
    }
  }
  if (speech.error) {
    text = text + ' ⚠ ' + speech.error;
  }
  info.textContent = text;
  info.classList.toggle('error', Boolean(speech.error));
  button.disabled = !canCreateSpeechHere() || speech.running || missing === 0;

  setFieldValue('sTtsEngine', engine);
  setFieldValue('sTtsAccent', app.settings.ttsAccent === 'us' ? 'us' : 'uk');
  const autoBox = byId('sAutoSpeech');
  if (autoBox) {
    autoBox.checked = app.settings.autoSpeech !== false;
  }
  const hereBox = byId('sSpeechHere');
  if (hereBox) {
    hereBox.checked = speechAllowedHere();
  }
  const cloudHelp = byId('speechCloudHelp');
  if (cloudHelp) {
    cloudHelp.classList.toggle('hidden', engine !== 'cloud');
  }
  const localHelp = byId('speechLocalHelp');
  if (localHelp) {
    localHelp.classList.toggle('hidden', engine !== 'local');
  }
  renderAudioHereInfo();
}

// Settings → Audio files: what THIS device has (to see quickly why a word has no sound)
function renderAudioHereInfo() {
  const info = byId('audioHereInfo');
  if (!info) return;
  const words = app.words.filter(word => !word.deleted && word.english);
  const here = words.filter(word => word.audio).length;
  const inCloud = words.filter(word => !word.audio && word.audioPath).length;
  const none = words.filter(word => !word.audio && !word.audioPath).length;
  let text = '📱 On this device: ' + here + ' of ' + words.length + ' word(s) have their audio file.';
  if (inCloud > 0) {
    text += cloud.session
      ? ' ' + inCloud + ' are still in the cloud – they download after each sync (or when the card appears).'
      : ' ' + inCloud + ' are in the cloud – sign in to download them.';
  }
  if (none > 0) {
    text += ' ' + none + ' have no audio file yet – make them on your computer ("Create audio now"),'
          + ' until then the browser voice reads them (on iPhone it is silent when the silent switch is on).';
  }
  if (typeof lastAudioProblem === 'string' && lastAudioProblem) {
    text += ' ⚠ ' + lastAudioProblem;
  }
  info.textContent = text;
  const testButton = byId('btnTestAudioFile');
  if (testButton) {
    testButton.disabled = here + inCloud === 0;
  }
}

// "▶ Test an audio file": plays one word's file and says what happened
function testAudioFile() {
  const result = byId('audioTestResult');
  const withFile = app.words.filter(word => !word.deleted && word.audio);
  const inCloud = app.words.filter(word => !word.deleted && !word.audio && word.audioPath);
  const word = randomItem(withFile.length > 0 ? withFile : inCloud);
  if (!word) return;
  if (result) {
    result.textContent = '⏳ “' + word.english + '”…';
  }
  playWordAudio(word).then(outcome => {
    let text;
    if (outcome === 'file') {
      text = '✔ Playing the audio file of “' + word.english + '”. Nothing heard? Turn the volume up '
           + '(and check Bluetooth headphones).';
    } else if (outcome === 'voice') {
      text = '“' + word.english + '”: the file could not be used here, so the browser voice read it. ' + (lastAudioProblem || '');
    } else if (outcome === 'blocked') {
      text = '⚠ The browser blocked the sound – tap the button again.';
    } else {
      text = 'Stopped.';
    }
    if (result) {
      result.textContent = text;
    }
    renderAudioHereInfo();
  });
}

/* ---------- Sync status on screen ---------- */

function setSyncStatus(status, detail) {
  cloud.status = status;
  cloud.detail = detail || '';
  renderSyncBadge();
  if (isViewActive('settings')) {
    renderAccountPanel();
  }
}

function countUnsyncedChanges() {
  const words = app.words.filter(word => word.dirty).length + app.tombstones.length;
  const history = Object.values(app.historyRows).filter(row => row.dirty).length;
  return words + history + app.mediaDeletes.length;
}

function renderSyncBadge() {
  const badge = byId('syncBadge');
  if (!isCloudConfigured()) {
    badge.classList.add('hidden');
    return;
  }
  badge.classList.remove('hidden');
  badge.classList.remove('warn');
  const waiting = cloud.session ? countUnsyncedChanges() : 0;
  let text = '☁ Synced';
  let title = cloud.lastSyncAt ? 'Last sync: ' + new Date(cloud.lastSyncAt).toLocaleString() : '';

  if (!cloud.session) {
    text = '☁ Sign in';
    title = 'Sign in to sync with your other devices';
  } else if (cloud.status === 'syncing') {
    text = '⟳ Syncing…';
  } else if (cloud.status === 'media') {
    text = '⟳ Media ' + cloud.detail;
    title = 'Downloading images and audio';
  } else if (cloud.status === 'offline') {
    text = '⚠ Offline';
    title = 'Saved on this device – it will sync when you are online';
    badge.classList.add('warn');
  } else if (cloud.status === 'error') {
    text = '⚠ Sync error';
    title = cloud.detail;
    badge.classList.add('warn');
  } else if (waiting > 0) {
    text = '☁ ' + waiting + ' to sync';
  } else if (!cloud.lastSyncAt) {
    text = '☁ Not synced';
  }
  badge.textContent = text;
  badge.title = title;
}

function renderAccountPanel() {
  renderSpeechPanel();                     // the audio-file panel depends on the login too
  const configured = isCloudConfigured();
  const signedIn = Boolean(cloud.session);
  byId('cloudNotConfigured').classList.toggle('hidden', configured);
  byId('signInForm').classList.toggle('hidden', !configured || signedIn);
  byId('signedInBox').classList.toggle('hidden', !configured || !signedIn);
  if (!configured || !signedIn) return;

  byId('signedInEmail').textContent = cloud.session.email || '';
  let info = cloud.lastSyncAt ? 'Last sync: ' + new Date(cloud.lastSyncAt).toLocaleString() + '.' : 'Not synced yet.';
  const waiting = countUnsyncedChanges();
  if (waiting > 0) info += ' ' + waiting + ' change(s) waiting to upload.';
  if (cloud.status === 'offline') info += ' You are offline.';
  if (cloud.status === 'media') info += ' Downloading images/audio ' + cloud.detail + '.';
  if (cloud.status === 'error') info += ' Last error: ' + cloud.detail;
  byId('syncInfo').textContent = info;
}

function renderCloudBanner() {
  const show = isCloudConfigured() && !cloud.session;
  byId('cloudBanner').classList.toggle('hidden', !show);
}

/* ---------- Buttons and events ---------- */

// Turn a sign-in error into: what went wrong + what to do
function explainSignInError(error) {
  const message = String(error.message || '');
  const code = String(error.code || '');

  // fetch() could not reach the server at all: no internet, wrong URL, or a blocked network
  if (error instanceof TypeError) {
    return 'Cannot reach Supabase. Check your internet and SUPABASE_URL in config.js. '
         + 'On a company network, *.supabase.co may be blocked – try your phone on 4G.';
  }
  // The user exists but was created without "Auto Confirm User"
  if (code === 'email_not_confirmed' || /email not confirmed/i.test(message)) {
    return 'This user is not confirmed. In Supabase: Authentication → Users → delete this user, '
         + 'then Add user → Create new user again and tick "Auto Confirm User".';
  }
  // Wrong password, or the email is not a user of THIS project
  if (code === 'invalid_credentials' || /invalid login credentials/i.test(message)) {
    return 'Wrong email or password, or this email is not in Supabase → Authentication → Users. '
         + 'Note: your Supabase dashboard login is NOT an app user.';
  }
  // The key in config.js is wrong (or it is the secret key, which browsers may not use)
  if (error.status === 401 || /api key/i.test(message)) {
    return 'Supabase does not accept the key in config.js. Copy the publishable key (sb_publishable_…) again. '
         + 'Never use the secret key.';
  }
  // The URL in config.js points to the wrong place
  if (error.status === 404) {
    return 'SUPABASE_URL in config.js looks wrong. It must look like https://xxxx.supabase.co (nothing after ".co").';
  }
  if (error.status === 429) {
    return 'Too many tries. Wait a few minutes, then try again.';
  }
  return message;
}

// Show (or hide, with no text) the red box under the Sign in button
function showSignInError(text, details) {
  const box = byId('signInError');
  // Old index.html still cached (no red box in it yet): use a toast instead of crashing
  if (!box) {
    if (text) {
      showToast('⚠ ' + text + (details ? ' (' + details + ')' : ''));
    }
    return;
  }
  box.textContent = '';                     // built with textContent: server text is never run as HTML
  if (!text) {
    box.classList.add('hidden');
    return;
  }
  const main = document.createElement('div');
  main.textContent = '⚠ ' + text;
  box.appendChild(main);
  if (details) {
    const small = document.createElement('div');
    small.className = 'sign-in-error-details';
    small.textContent = 'Details: ' + details;
    box.appendChild(small);
  }
  box.classList.remove('hidden');
}

async function handleSignIn(event) {
  event.preventDefault();
  const email = byId('signInEmail').value.trim();
  const password = byId('signInPassword').value;
  if (!email || !password) {
    showSignInError('Enter your email and password.');
    return;
  }
  showSignInError('');                      // hide the error of the last try
  const button = byId('btnSignIn');
  button.disabled = true;
  button.textContent = 'Signing in…';
  try {
    await signIn(email, password);
    byId('signInPassword').value = '';
    showToast('Signed in – syncing your words');
    renderAccountPanel();
    renderCloudBanner();
    syncNow();                             // runs in the background; the badge shows the progress
  } catch (error) {
    console.error('Sign in failed:', error);
    // Technical details from Supabase, e.g. "400 invalid_credentials – Invalid login credentials"
    let details = error.message;
    if (error.status) {
      details = error.status + (error.code ? ' ' + error.code : '') + ' – ' + error.message;
    }
    showSignInError(explainSignInError(error), details);
  } finally {
    button.disabled = false;
    button.textContent = 'Sign in';
    renderAccountPanel();
    renderSyncBadge();
  }
}

async function handleSignOut() {
  const waiting = countUnsyncedChanges();
  if (waiting > 0 && !confirm(waiting + ' change(s) are not uploaded yet. Sign out anyway?\n(They stay on this device.)')) {
    return;
  }
  await signOut();
  setSyncStatus('idle');
  renderAccountPanel();
  renderCloudBanner();
  showToast('Signed out – your words stay on this device');
}

function bindSpeechEvents() {
  const button = byId('btnCreateSpeech');
  if (button) {
    button.addEventListener('click', () => {
      speech.error = '';
      queueSpeech(app.words.filter(wordNeedsSpeech), true);
      renderSpeechPanel();
    });
  }
  const testButton = byId('btnTestAudioFile');
  if (testButton) {
    testButton.addEventListener('click', testAudioFile);
  }
  const engine = byId('sTtsEngine');
  if (engine) {
    engine.addEventListener('change', () => {
      app.settings.ttsEngine = engine.value;
      speech.error = '';
      saveSettings();
      renderSpeechPanel();
    });
  }
  const hereBox = byId('sSpeechHere');
  if (hereBox) {
    hereBox.addEventListener('change', () => {
      app.settings.speechHere = hereBox.checked;
      saveSettings();
      renderSpeechPanel();
    });
  }
  const accent = byId('sTtsAccent');
  if (accent) {
    accent.addEventListener('change', () => {
      app.settings.ttsAccent = accent.value;
      saveSettings();
    });
  }
  const autoBox = byId('sAutoSpeech');
  if (autoBox) {
    autoBox.addEventListener('change', () => {
      app.settings.autoSpeech = autoBox.checked;
      saveSettings();
    });
  }
}

function bindCloudEvents() {
  bindSpeechEvents();
  byId('signInForm').addEventListener('submit', handleSignIn);
  byId('btnSyncNow').addEventListener('click', () => syncNow());
  byId('btnSignOut').addEventListener('click', handleSignOut);
  byId('syncBadge').addEventListener('click', () => showView('settings'));
  byId('btnBannerSignIn').addEventListener('click', () => showView('settings'));
  window.addEventListener('online', () => syncNow());
  window.addEventListener('offline', () => setSyncStatus('offline'));
  // Coming back to the app (phone unlocked, tab opened): get the newest data.
  // Leaving the app: upload the last changes now.
  document.addEventListener('visibilitychange', () => {
    if (cloud.session) {
      syncNow();
    }
  });
}

async function loadCloudState() {
  cloud.session = (await vocabDb.getMeta('session')) || null;
  cloud.lastSyncAt = (await vocabDb.getMeta('lastSyncAt')) || 0;
  if (!isCloudConfigured()) {
    cloud.session = null;                  // sync is switched off in config.js
  }
}
