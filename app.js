// ---------- Supabase ----------
const supabase = window.supabase.createClient(window.SUPABASE_URL, window.SUPABASE_ANON_KEY);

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
const COLOR_PALETTE = ['#2de2e6', '#ff2ec4', '#f9f871', '#39ff88', '#ff8c42', '#7c83ff', '#ff5d5d', '#5de0ff'];

// ---------- State ----------
let currentUser = null;      // { id, display_name, color }
let allUsers = [];           // all profiles, for legend + colors
let usersById = {};
let viewDate = new Date();   // month currently displayed
viewDate.setDate(1);
let monthWorkouts = {};      // dateKey -> [{user_id, type, duration, mood, comment}]
let selectedDateKey = null;
let selectedType = null;
let selectedMood = null;
let selectedColor = COLOR_PALETTE[0];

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
  if (msg.includes('Invalid login credentials')) return 'неверный email или пароль';
  if (msg.includes('already registered') || msg.includes('already exists')) return 'этот email уже зарегистрирован';
  if (msg.includes('Password should be')) return 'пароль слишком простой (минимум 6 символов)';
  return msg || 'что-то пошло не так';
}

// ---------- Screens ----------
function showScreen(name) {
  $('#login-screen').classList.toggle('hidden', name !== 'login');
  $('#main-screen').classList.toggle('hidden', name !== 'main');
}

// ---------- Auth ----------
async function loadCurrentProfile(userId) {
  const { data, error } = await supabase
    .from('profiles')
    .select('id, display_name, color')
    .eq('id', userId)
    .maybeSingle();
  if (error || !data) throw new Error('профиль не найден — попробуй зайти ещё раз');
  currentUser = { id: data.id, display_name: data.display_name, color: data.color };
}

async function login(email, password) {
  const { data, error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
  if (error) throw new Error(authErrorText(error));
  await loadCurrentProfile(data.user.id);
}

async function register(name, email, password, color) {
  const { data, error } = await supabase.auth.signUp({ email: email.trim(), password });
  if (error) throw new Error(authErrorText(error));

  if (!data.session) {
    // подтверждение email включено в настройках Supabase — сессии пока нет
    return { needsConfirmation: true };
  }

  const { error: profileError } = await supabase
    .from('profiles')
    .insert({ id: data.user.id, display_name: name, color });
  if (profileError) throw new Error('аккаунт создан, но профиль не сохранился — напиши мне');

  currentUser = { id: data.user.id, display_name: name, color };
  return { needsConfirmation: false };
}

async function logout() {
  await supabase.auth.signOut();
  currentUser = null;
  showScreen('login');
}

// ---------- Data loading ----------
async function loadAllUsers() {
  const { data, error } = await supabase.from('profiles').select('id, display_name, color');
  if (error) { console.error(error); return; }
  allUsers = data || [];
  usersById = Object.fromEntries(allUsers.map(u => [u.id, u]));
  renderLegend();
}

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

  const { data, error } = await supabase
    .from('workouts')
    .select('user_id, date, type, duration, mood, comment')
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
    row.innerHTML = `<span class="dot" style="background:${u?.color || '#888'}"></span>
      ${u?.display_name || '?'} — ${TYPE_LABELS[w.type] || w.type}, ${w.duration} мин ${MOOD_EMOJI[w.mood] || ''}`;
    preview.appendChild(row);
  });

  selectedType = mine ? mine.type : null;
  selectedMood = mine ? mine.mood : null;
  $('#duration').value = mine ? mine.duration : 30;
  $('#comment').value = mine ? (mine.comment || '') : '';
  $('#modal-error').classList.add('hidden');

  $all('.type-btn').forEach(b => b.classList.toggle('selected', b.dataset.type === selectedType));
  $all('.mood-btn').forEach(b => b.classList.toggle('selected', Number(b.dataset.mood) === selectedMood));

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
  if (!selectedMood) { errorEl.textContent = 'отметь настроение'; errorEl.classList.remove('hidden'); return; }
  const duration = Number($('#duration').value);
  if (!duration || duration < 5) { errorEl.textContent = 'укажи длительность'; errorEl.classList.remove('hidden'); return; }

  const payload = {
    user_id: currentUser.id,
    date: selectedDateKey,
    type: selectedType,
    duration,
    mood: selectedMood,
    comment: $('#comment').value.trim() || null,
    updated_at: new Date().toISOString(),
  };

  const { error } = await supabase.from('workouts').upsert(payload, { onConflict: 'user_id,date' });
  if (error) { errorEl.textContent = 'не сохранилось, попробуй ещё раз'; errorEl.classList.remove('hidden'); return; }

  await loadMonthWorkouts();
  renderCalendar();
  closeModal();
}

async function deleteEntry() {
  if (!selectedDateKey) return;
  const { error } = await supabase.from('workouts')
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
  supabase
    .channel('workouts-live')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'workouts' }, async () => {
      if (!currentUser) return;
      await loadMonthWorkouts();
      renderCalendar();
      if (selectedDateKey) openDayModal(selectedDateKey);
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'profiles' }, async () => {
      if (!currentUser) return;
      await loadAllUsers();
      renderCalendar();
    })
    .subscribe();
}

// ---------- Auth tabs & color picker ----------
function renderColorGrid() {
  const el = $('#color-grid');
  el.innerHTML = '';
  COLOR_PALETTE.forEach((color, i) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'color-swatch' + (i === 0 ? ' selected' : '');
    btn.style.background = color;
    btn.style.color = color;
    btn.dataset.color = color;
    btn.addEventListener('click', () => {
      selectedColor = color;
      $all('.color-swatch').forEach(s => s.classList.toggle('selected', s === btn));
    });
    el.appendChild(btn);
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
      await login($('#email').value, $('#password').value);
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
      const name = $('#reg-name').value.trim();
      if (!name) throw new Error('укажи имя');

      const result = await register(name, $('#reg-email').value, $('#reg-password').value, selectedColor);

      if (result.needsConfirmation) {
        noticeEl.textContent = 'мы отправили письмо для подтверждения. перейди по ссылке в письме, потом вернись и войди на вкладке «вход».';
        noticeEl.classList.remove('hidden');
        return;
      }

      await boot();
    } catch (err) {
      errorEl.textContent = err.message;
      errorEl.classList.remove('hidden');
    } finally {
      btn.disabled = false;
    }
  });

  $('#logout-btn').addEventListener('click', logout);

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
    selectedMood = Number(btn.dataset.mood);
    $all('.mood-btn').forEach(b => b.classList.toggle('selected', b === btn));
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
async function boot() {
  showScreen('main');
  await loadAllUsers();
  await loadMonthWorkouts();
  renderCalendar();
}

(async function init() {
  wireEvents();
  renderColorGrid();
  subscribeRealtime();

  const { data: { session } } = await supabase.auth.getSession();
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
