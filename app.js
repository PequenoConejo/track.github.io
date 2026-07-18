// ---------- Supabase ----------
const sb = window.supabase.createClient(window.SUPABASE_URL, window.SUPABASE_ANON_KEY);

// ---------- Constants ----------
const TYPE_LABELS = {
  cardio: 'кардио',
  strength: 'силовая',
  stretch: 'растяжка',
  yoga: 'йога',
  other: 'другое',
};
const MOOD_EMOJI = { 1: '😢', 2: '🙁', 3: '😐', 4: '🙂', 5: '😄' };
const MONTHS = ['январь','февраль','март','апрель','май','июнь','июль','август','сентябрь','октябрь','ноябрь','декабрь'];
const COLOR_PALETTE = [
  '#2de2e6', '#ff2ec4', '#f9f871', '#39ff88', '#ff8c42', '#7c83ff', '#ff5d5d', '#5de0ff',
  '#c774ff', '#ffd23f', '#00ffa3', '#ff6ec7', '#4dabf7', '#ff9f43', '#a0ff4d', '#ff4d94',
];

// ---------- State ----------
let currentUser = null;      // { id, username, display_name, color }
let allUsers = [];           // people whose workouts are visible to me (me + who shared with me)
let usersById = {};
let sharedWithMe = [];       // profiles of people who shared their workouts with me
let sharedByMe = [];         // profiles of people I've shared my workouts with
let outgoingIdSet = new Set(); // ids I've shared with (for "mutual" detection)
let viewDate = new Date();   // month currently displayed
viewDate.setDate(1);
let monthWorkouts = {};      // dateKey -> [{user_id, type, duration, mood, difficulty, comment}]
let selectedDateKey = null;
let selectedType = null;
let selectedMood = null;
let selectedDifficulty = null;
let selectedColor = COLOR_PALETTE[0];

function slugify(name) {
  return name.trim().toLowerCase();
}

const USERNAME_RE = /^[a-z0-9_-]{3,20}$/;

function validateUsername(raw) {
  const uname = slugify(raw);
  if (!USERNAME_RE.test(uname)) {
    throw new Error('логин: 3–20 символов, только латинские буквы, цифры, - и _');
  }
  return uname;
}

// Supabase Auth умеет входить только по email, а не по логину — поэтому
// под капотом на каждый логин генерируется служебный адрес на несуществующем
// домене (.invalid зарезервирован именно для таких случаев, RFC 2606).
// Пользователь его никогда не видит и не вводит. ВАЖНО: это работает только
// если в Supabase выключено "Confirm email" — иначе письмо с подтверждением
// улетит в никуда и войти будет невозможно.
function usernameToAuthEmail(username) {
  return `${username}@noemail.invalid`;
}

// ---------- Helpers ----------
function dateKey(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}
function todayKey() { return dateKey(new Date()); }
function $(sel) { return document.querySelector(sel); }
function $all(sel) { return Array.from(document.querySelectorAll(sel)); }

function authErrorText(error) {
  const msg = error?.message || '';
  if (msg.includes('Invalid login credentials')) return 'неверный логин или пароль';
  if (msg.includes('already registered') || msg.includes('already exists')) return 'этот логин уже занят, выбери другой';
  if (msg.includes('Password should be')) return 'пароль слишком простой (минимум 6 символов)';
  if (msg.includes('profiles_username_key') || msg.includes('duplicate key')) return 'этот логин уже занят, выбери другой';
  return msg || 'что-то пошло не так';
}

// ---------- Screens ----------
function showScreen(name) {
  $('#login-screen').classList.toggle('hidden', name !== 'login');
  $('#main-screen').classList.toggle('hidden', name !== 'main');
}

// ---------- Auth ----------
async function loadCurrentProfile(userId) {
  const { data, error } = await sb
    .from('profiles')
    .select('id, username, display_name, color')
    .eq('id', userId)
    .maybeSingle();
  if (error || !data) throw new Error('профиль не найден — попробуй зайти ещё раз');
  currentUser = { id: data.id, username: data.username, display_name: data.display_name, color: data.color };
}

async function login(usernameRaw, password) {
  const username = slugify(usernameRaw);
  const { data, error } = await sb.auth.signInWithPassword({ email: usernameToAuthEmail(username), password });
  if (error) throw new Error(authErrorText(error));
  await loadCurrentProfile(data.user.id);
}

async function register(usernameRaw, displayName, password, color) {
  const username = validateUsername(usernameRaw);
  const name = displayName.trim();
  if (!name) throw new Error('укажи имя');

  const { data, error } = await sb.auth.signUp({ email: usernameToAuthEmail(username), password });
  if (error) throw new Error(authErrorText(error));

  if (!data.session) {
    // Значит в Supabase всё ещё включено "Confirm email" — с логином вместо
    // почты это тупик, подтверждать там нечего (адрес не настоящий).
    throw new Error('в Supabase должно быть выключено "Confirm email" (Authentication → Sign In/Providers → Email), иначе вход по логину не заработает');
  }

  const { error: profileError } = await sb
    .from('profiles')
    .insert({ id: data.user.id, username, display_name: name, color });
  if (profileError) throw new Error(authErrorText(profileError));

  currentUser = { id: data.user.id, username, display_name: name, color };
}

async function logout() {
  await sb.auth.signOut();
  currentUser = null;
  showScreen('login');
}

// ---------- Sharing / friends ----------
async function loadShares() {
  const [{ data: incoming, error: inErr }, { data: outgoing, error: outErr }] = await Promise.all([
    sb.from('shares').select('sharer_id').eq('viewer_id', currentUser.id),
    sb.from('shares').select('viewer_id').eq('sharer_id', currentUser.id),
  ]);
  if (inErr || outErr) { console.error(inErr || outErr); return; }

  const incomingIds = (incoming || []).map(r => r.sharer_id);
  const outgoingIds = (outgoing || []).map(r => r.viewer_id);
  outgoingIdSet = new Set(outgoingIds);

  const allIds = Array.from(new Set([...incomingIds, ...outgoingIds]));
  let profilesById = {};
  if (allIds.length) {
    const { data: profs, error: profErr } = await sb
      .from('profiles')
      .select('id, username, display_name, color')
      .in('id', allIds);
    if (profErr) { console.error(profErr); return; }
    profilesById = Object.fromEntries((profs || []).map(p => [p.id, p]));
  }

  sharedWithMe = incomingIds.map(id => profilesById[id]).filter(Boolean);
  sharedByMe = outgoingIds.map(id => profilesById[id]).filter(Boolean);

  buildVisibleUsers();
  renderFriendsPanel();
}

function buildVisibleUsers() {
  allUsers = [
    { id: currentUser.id, display_name: currentUser.display_name, color: currentUser.color },
    ...sharedWithMe,
  ];
  usersById = Object.fromEntries(allUsers.map(u => [u.id, u]));
  renderLegend();
}

function renderFriendsPanel() {
  const outEl = $('#sharing-out-list');
  outEl.innerHTML = sharedByMe.length ? '' : '<p class="empty-note">пока никому не расшарено</p>';
  sharedByMe.forEach(u => {
    const chip = document.createElement('div');
    chip.className = 'friend-chip';
    chip.innerHTML = `<span class="legend-dot" style="background:${u.color}"></span>
      <span class="friend-chip-name">${u.display_name}</span>
      <button type="button" class="chip-remove" data-id="${u.id}" aria-label="убрать доступ">&times;</button>`;
    outEl.appendChild(chip);
  });
  outEl.querySelectorAll('.chip-remove').forEach(btn =>
    btn.addEventListener('click', () => revokeShare(btn.dataset.id))
  );

  const inEl = $('#sharing-in-list');
  inEl.innerHTML = sharedWithMe.length ? '' : '<p class="empty-note">пока никто не поделился</p>';
  sharedWithMe.forEach(u => {
    const mutual = outgoingIdSet.has(u.id);
    const chip = document.createElement('div');
    chip.className = 'friend-chip';
    chip.innerHTML = `<span class="legend-dot" style="background:${u.color}"></span>
      <span class="friend-chip-name">${u.display_name}</span>
      ${mutual ? '<span class="mutual-badge">взаимно</span>' : `<button type="button" class="btn-mini chip-share-back" data-id="${u.id}">в ответ</button>`}`;
    inEl.appendChild(chip);
  });
  inEl.querySelectorAll('.chip-share-back').forEach(btn =>
    btn.addEventListener('click', () => createShare(btn.dataset.id))
  );
}

async function shareByUsername(rawUsername) {
  const uname = slugify(rawUsername);
  if (!uname) throw new Error('введи логин друга');
  const { data: friend, error } = await sb
    .from('profiles')
    .select('id, username, display_name, color')
    .eq('username', uname)
    .maybeSingle();
  if (error) throw new Error('не получилось найти пользователя');
  if (!friend) throw new Error('пользователь с таким логином не найден');
  if (friend.id === currentUser.id) throw new Error('нельзя поделиться с самим собой');
  await createShare(friend.id);
}

async function createShare(friendId) {
  const { error } = await sb.from('shares').insert({ sharer_id: currentUser.id, viewer_id: friendId });
  if (error) {
    if (error.code === '23505') throw new Error('ты уже делишься с этим человеком');
    throw new Error('не получилось поделиться, попробуй ещё раз');
  }
  await loadShares();
}

async function revokeShare(friendId) {
  const { error } = await sb.from('shares')
    .delete()
    .eq('sharer_id', currentUser.id)
    .eq('viewer_id', friendId);
  if (error) { console.error(error); return; }
  await loadShares();
}

async function refreshVisibleUsersAndCalendar() {
  await loadMonthWorkouts();
  renderCalendar();
}

async function updateColor(newColor) {
  const { error } = await sb.from('profiles').update({ color: newColor }).eq('id', currentUser.id);
  if (error) throw new Error('не получилось сохранить цвет, попробуй ещё раз');
  currentUser.color = newColor;
  updateTopbarProfileButton();
  buildVisibleUsers();
  renderCalendar();
}

async function updateDisplayName(newName) {
  const name = newName.trim();
  if (!name) throw new Error('имя не может быть пустым');
  const { error } = await sb.from('profiles').update({ display_name: name }).eq('id', currentUser.id);
  if (error) throw new Error('не получилось сохранить имя, попробуй ещё раз');
  currentUser.display_name = name;
  updateTopbarProfileButton();
  buildVisibleUsers();
  renderCalendar();
}

// ---------- Data loading ----------
function renderLegend() {
  const el = $('#legend');
  el.innerHTML = '';
  allUsers.forEach(u => {
    const chip = document.createElement('span');
    chip.className = 'legend-chip';
    chip.innerHTML = `<span class="legend-dot" style="background:${u.color}"></span>${u.display_name}`;
    el.appendChild(chip);
  });
}

async function loadMonthWorkouts() {
  const y = viewDate.getFullYear();
  const m = viewDate.getMonth();
  const start = dateKey(new Date(y, m, 1));
  const end = dateKey(new Date(y, m + 1, 0));

  const { data, error } = await sb
    .from('workouts')
    .select('user_id, date, type, duration, mood, difficulty, comment')
    .gte('date', start)
    .lte('date', end);

  if (error) { console.error(error); return; }

  monthWorkouts = {};
  (data || []).forEach(w => {
    if (!monthWorkouts[w.date]) monthWorkouts[w.date] = [];
    monthWorkouts[w.date].push(w);
  });
}

// ---------- Calendar rendering ----------
function renderMonthLabel() {
  $('#month-label').textContent = `${MONTHS[viewDate.getMonth()]} ${viewDate.getFullYear()}`;
}

function stampBackground(entries) {
  if (!entries || entries.length === 0) return 'var(--border)';
  if (entries.length === 1) return usersById[entries[0].user_id]?.color || 'var(--border)';
  const slice = 100 / entries.length;
  const stops = entries.map((w, i) => {
    const color = usersById[w.user_id]?.color || '#888';
    return `${color} ${i * slice}% ${(i + 1) * slice}%`;
  });
  return `conic-gradient(${stops.join(', ')})`;
}

function renderCalendar() {
  renderMonthLabel();
  const grid = $('#calendar');
  grid.innerHTML = '';

  const y = viewDate.getFullYear();
  const m = viewDate.getMonth();
  const firstDay = new Date(y, m, 1);
  const daysInMonth = new Date(y, m + 1, 0).getDate();
  const leadingBlanks = (firstDay.getDay() + 6) % 7; // Monday-first
  const tKey = todayKey();

  for (let i = 0; i < leadingBlanks; i++) {
    const blank = document.createElement('div');
    blank.className = 'day-cell empty';
    grid.appendChild(blank);
  }

  for (let day = 1; day <= daysInMonth; day++) {
    const d = new Date(y, m, day);
    const key = dateKey(d);
    const entries = monthWorkouts[key] || [];
    const isFuture = key > tKey;

    const cell = document.createElement('div');
    cell.className = 'day-cell' + (key === tKey ? ' today' : '');

    const stamp = document.createElement('button');
    stamp.type = 'button';
    stamp.className = 'day-stamp' + (entries.length ? ' has-entries' : '');
    stamp.style.background = stampBackground(entries);
    stamp.disabled = isFuture;
    stamp.innerHTML = `<span class="day-num">${day}</span>`;
    if (!isFuture) stamp.addEventListener('click', () => openDayModal(key));

    cell.appendChild(stamp);
    grid.appendChild(cell);
  }
}

// ---------- Modal ----------
function openDayModal(key) {
  selectedDateKey = key;
  const d = new Date(key + 'T00:00:00');
  $('#modal-date').textContent = d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', weekday: 'long' });

  const entries = monthWorkouts[key] || [];
  const mine = entries.find(w => w.user_id === currentUser.id);

  const preview = $('#entries-preview');
  preview.innerHTML = '';
  entries.forEach(w => {
    const u = usersById[w.user_id];
    const row = document.createElement('div');
    row.className = 'entry-row' + (w.user_id === currentUser.id ? ' mine' : '');
    const moodPart = w.mood ? ` ${MOOD_EMOJI[w.mood] || ''}` : '';
    const difficultyPart = w.difficulty ? ` · сложность ${w.difficulty}/5` : '';
    row.innerHTML = `<span class="dot" style="background:${u?.color || '#888'}"></span>
      ${u?.display_name || '?'} — ${TYPE_LABELS[w.type] || w.type}, ${w.duration} мин${moodPart}${difficultyPart}`;
    preview.appendChild(row);
  });

  selectedType = mine ? mine.type : null;
  selectedMood = mine ? (mine.mood || null) : null;
  selectedDifficulty = mine ? (mine.difficulty || null) : null;
  $('#duration').value = mine ? mine.duration : 30;
  $('#comment').value = mine ? (mine.comment || '') : '';
  $('#modal-error').classList.add('hidden');

  $all('.type-btn').forEach(b => b.classList.toggle('selected', b.dataset.type === selectedType));
  $all('.mood-btn').forEach(b => b.classList.toggle('selected', Number(b.dataset.mood) === selectedMood));
  $all('.difficulty-btn').forEach(b => b.classList.toggle('selected', Number(b.dataset.difficulty) === selectedDifficulty));

  $('#delete-entry').classList.toggle('hidden', !mine);
  $('#save-entry').textContent = mine ? 'обновить' : 'сохранить';

  $('#day-modal').classList.remove('hidden');
}

function closeModal() {
  $('#day-modal').classList.add('hidden');
  selectedDateKey = null;
}

async function saveEntry(e) {
  e.preventDefault();
  const errorEl = $('#modal-error');
  errorEl.classList.add('hidden');

  if (!selectedType) { errorEl.textContent = 'выбери тип тренировки'; errorEl.classList.remove('hidden'); return; }
  const duration = Number($('#duration').value);
  if (!duration || duration < 5) { errorEl.textContent = 'укажи длительность'; errorEl.classList.remove('hidden'); return; }

  const payload = {
    user_id: currentUser.id,
    date: selectedDateKey,
    type: selectedType,
    duration,
    mood: selectedMood || null,
    difficulty: selectedDifficulty || null,
    comment: $('#comment').value.trim() || null,
    updated_at: new Date().toISOString(),
  };

  const { error } = await sb.from('workouts').upsert(payload, { onConflict: 'user_id,date' });
  if (error) { errorEl.textContent = 'не сохранилось, попробуй ещё раз'; errorEl.classList.remove('hidden'); return; }

  await loadMonthWorkouts();
  renderCalendar();
  closeModal();
}

async function deleteEntry() {
  if (!selectedDateKey) return;
  const { error } = await sb.from('workouts')
    .delete()
    .eq('user_id', currentUser.id)
    .eq('date', selectedDateKey);
  if (error) { console.error(error); return; }
  await loadMonthWorkouts();
  renderCalendar();
  closeModal();
}

// ---------- Realtime ----------
function subscribeRealtime() {
  sb
    .channel('workouts-live')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'workouts' }, async () => {
      if (!currentUser) return;
      await loadMonthWorkouts();
      renderCalendar();
      if (selectedDateKey) openDayModal(selectedDateKey);
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'profiles' }, async () => {
      if (!currentUser) return;
      buildVisibleUsers();
      renderCalendar();
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'shares' }, async () => {
      if (!currentUser) return;
      await loadShares();
      await refreshVisibleUsersAndCalendar();
    })
    .subscribe();
}

// ---------- Auth tabs & color picker ----------
function renderColorSwatches(containerId, selected, onSelect) {
  const el = document.getElementById(containerId);
  el.innerHTML = '';
  COLOR_PALETTE.forEach(color => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'color-swatch' + (color === selected ? ' selected' : '');
    btn.style.background = color;
    btn.style.color = color;
    btn.dataset.color = color;
    btn.addEventListener('click', () => onSelect(color));
    el.appendChild(btn);
  });
}

function renderRegisterColorGrid() {
  renderColorSwatches('color-grid', selectedColor, (color) => {
    selectedColor = color;
    renderRegisterColorGrid();
  });
}

async function openProfileModal() {
  $('#profile-name').textContent = `@${currentUser.username}`;
  $('#profile-display-name-input').value = currentUser.display_name;
  $('#profile-name-notice').classList.add('hidden');
  renderProfileColorGrid();
  $('#profile-color-notice').classList.add('hidden');
  $('#profile-modal').classList.remove('hidden');
  await loadShares();
}

function renderProfileColorGrid() {
  renderColorSwatches('profile-color-grid', currentUser.color, async (color) => {
    if (color === currentUser.color) return;
    try {
      await updateColor(color);
      renderProfileColorGrid();
      const notice = $('#profile-color-notice');
      notice.classList.remove('hidden');
      clearTimeout(renderProfileColorGrid._t);
      renderProfileColorGrid._t = setTimeout(() => notice.classList.add('hidden'), 1800);
    } catch (err) {
      console.error(err);
    }
  });
}

function switchAuthTab(tab) {
  $all('.auth-tab').forEach(t => t.classList.toggle('selected', t.dataset.tab === tab));
  $('#login-form').classList.toggle('hidden', tab !== 'login');
  $('#register-form').classList.toggle('hidden', tab !== 'register');
}

// ---------- Wiring ----------
function wireEvents() {
  $all('.auth-tab').forEach(tab => tab.addEventListener('click', () => switchAuthTab(tab.dataset.tab)));

  $('#login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errorEl = $('#login-error');
    errorEl.classList.add('hidden');
    const btn = $('#login-btn');
    btn.disabled = true;
    try {
      await login($('#login-username').value, $('#password').value);
      await boot();
    } catch (err) {
      errorEl.textContent = err.message;
      errorEl.classList.remove('hidden');
    } finally {
      btn.disabled = false;
    }
  });

  $('#register-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errorEl = $('#register-error');
    const noticeEl = $('#register-notice');
    errorEl.classList.add('hidden');
    noticeEl.classList.add('hidden');
    const btn = $('#register-btn');
    btn.disabled = true;
    try {
      await register($('#reg-username').value, $('#reg-name').value, $('#reg-password').value, selectedColor);
      await boot();
    } catch (err) {
      errorEl.textContent = err.message;
      errorEl.classList.remove('hidden');
    } finally {
      btn.disabled = false;
    }
  });

  $('#save-display-name-btn').addEventListener('click', async () => {
    const notice = $('#profile-name-notice');
    notice.classList.add('hidden');
    try {
      await updateDisplayName($('#profile-display-name-input').value);
      notice.textContent = 'имя обновлено';
      notice.classList.remove('hidden');
      clearTimeout(notice._t);
      notice._t = setTimeout(() => notice.classList.add('hidden'), 1800);
    } catch (err) {
      notice.textContent = err.message;
      notice.classList.remove('hidden');
    }
  });

  $('#logout-btn').addEventListener('click', logout);

  $('#profile-btn').addEventListener('click', openProfileModal);
  $('#profile-modal-close').addEventListener('click', () => $('#profile-modal').classList.add('hidden'));
  $('#profile-modal').addEventListener('click', (e) => { if (e.target.id === 'profile-modal') $('#profile-modal').classList.add('hidden'); });

  $('#add-friend-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errorEl = $('#friend-error');
    const noticeEl = $('#friend-notice');
    errorEl.classList.add('hidden');
    noticeEl.classList.add('hidden');
    const btn = $('#add-friend-btn');
    btn.disabled = true;
    try {
      await shareByUsername($('#friend-username').value);
      $('#friend-username').value = '';
      noticeEl.textContent = 'готово — теперь этот человек видит твои тренировки';
      noticeEl.classList.remove('hidden');
      await refreshVisibleUsersAndCalendar();
    } catch (err) {
      errorEl.textContent = err.message;
      errorEl.classList.remove('hidden');
    } finally {
      btn.disabled = false;
    }
  });

  $('#prev-month').addEventListener('click', async () => {
    viewDate.setMonth(viewDate.getMonth() - 1);
    await loadMonthWorkouts();
    renderCalendar();
  });
  $('#next-month').addEventListener('click', async () => {
    viewDate.setMonth(viewDate.getMonth() + 1);
    await loadMonthWorkouts();
    renderCalendar();
  });

  $('#modal-close').addEventListener('click', closeModal);
  $('#day-modal').addEventListener('click', (e) => { if (e.target.id === 'day-modal') closeModal(); });

  $all('.type-btn').forEach(btn => btn.addEventListener('click', () => {
    selectedType = btn.dataset.type;
    $all('.type-btn').forEach(b => b.classList.toggle('selected', b === btn));
  }));

  $all('.mood-btn').forEach(btn => btn.addEventListener('click', () => {
    selectedMood = selectedMood === Number(btn.dataset.mood) ? null : Number(btn.dataset.mood);
    $all('.mood-btn').forEach(b => b.classList.toggle('selected', b.dataset.mood == selectedMood));
  }));

  $all('.difficulty-btn').forEach(btn => btn.addEventListener('click', () => {
    selectedDifficulty = selectedDifficulty === Number(btn.dataset.difficulty) ? null : Number(btn.dataset.difficulty);
    $all('.difficulty-btn').forEach(b => b.classList.toggle('selected', b.dataset.difficulty == selectedDifficulty));
  }));

  $('#dur-minus').addEventListener('click', () => {
    const inp = $('#duration');
    inp.value = Math.max(5, Number(inp.value) - 5);
  });
  $('#dur-plus').addEventListener('click', () => {
    const inp = $('#duration');
    inp.value = Math.min(480, Number(inp.value) + 5);
  });

  $('#workout-form').addEventListener('submit', saveEntry);
  $('#delete-entry').addEventListener('click', deleteEntry);
}

// ---------- Boot ----------
function updateTopbarProfileButton() {
  $('#profile-btn-name').textContent = currentUser.display_name;
  $('#profile-btn-dot').style.background = currentUser.color;
}

async function boot() {
  showScreen('main');
  updateTopbarProfileButton();
  await loadShares();
  await loadMonthWorkouts();
  renderCalendar();
}

(async function init() {
  wireEvents();
  renderRegisterColorGrid();
  subscribeRealtime();

  const { data: { session } } = await sb.auth.getSession();
  if (session) {
    try {
      await loadCurrentProfile(session.user.id);
      await boot();
    } catch {
      showScreen('login');
    }
  } else {
    showScreen('login');
  }
})();
