/* =====================================================================
   입시나침반 실서비스 모드
   config.js에 Supabase 주소가 있으면 데모(브라우저 저장) 기능을 서버 기능으로 교체합니다.
   ===================================================================== */
(function () {
  const C = window.CONFIG || {};

  if (!C.supabaseUrl || !C.supabaseAnonKey || !window.supabase) {
    console.info('[입시나침반] 데모 모드로 동작합니다. config.js를 채우면 실서비스 모드가 됩니다.');
    return;
  }

  const sb = window.supabase.createClient(C.supabaseUrl, C.supabaseAnonKey);
  window.SB = sb;
  document.querySelectorAll('.demo-only').forEach(e => e.remove());
  window.resetDemo = () => {};

  const msg = (t, cls = 'b-bad') => { if ($('u_msg')) $('u_msg').innerHTML = `<p class="badge ${cls}">${esc(t)}</p>`; };

  // Edge Function 호출 (로그인 토큰 자동 첨부)
  async function fn(name, body, method = 'POST') {
    const { data: { session } } = await sb.auth.getSession();
    const r = await fetch(`${C.supabaseUrl}/functions/v1/${name}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        apikey: C.supabaseAnonKey,
        Authorization: 'Bearer ' + (session ? session.access_token : C.supabaseAnonKey)
      },
      body: method === 'GET' ? undefined : JSON.stringify(body || {})
    });
    const j = await r.json().catch(() => ({ error: '서버 응답을 읽지 못했습니다.' }));
    if (!r.ok) throw new Error(j.error || '요청이 실패했습니다.');
    return j;
  }
  window.API = fn;

  async function refreshUser() {
    const { data: { user } } = await sb.auth.getUser();
    const t = user ? (user.email || '로그인됨') : '비회원';
    $('userState').textContent = t;
    document.querySelectorAll('.ustate').forEach(e => e.textContent = t);
    return user;
  }
  sb.auth.onAuthStateChange(() => refreshUser());
  refreshUser();

  /* ---------- 2단계: 로그인 + 본인인증 ---------- */
  window.stepAuth = async function () {
    setStep(1);
    const user = await refreshUser();
    if (!user) {
      $('u_body').innerHTML = `
        <p>먼저 이메일로 로그인합니다. 입력한 주소로 6자리 인증 코드가 발송됩니다.</p>
        <div class="row"><div><label>이메일</label><input id="l_email" type="email" placeholder="you@example.com"></div>
        <div style="flex:0 0 auto"><button class="btn ghost" onclick="sendOtp()">코드 받기</button></div></div>
        <div class="row hide" id="l_codeRow"><div><label>인증 코드</label><input id="l_code" inputmode="numeric" maxlength="6"></div>
        <div style="flex:0 0 auto"><button class="btn" onclick="verifyOtp()">로그인</button></div></div>
        <div id="u_msg"></div>`;
      return;
    }
    $('u_body').innerHTML = `
      <p><b>${esc(user.email)}</b>로 로그인했습니다.</p>
      <p>휴대폰 본인인증으로 <b>한 사람당 1건</b>을 확인합니다. 실명은 저장하지 않고, 인증사가 준 고유값(CI)을 암호화한 값만 보관합니다. 만 14세 미만은 이 단계에서 자동으로 막힙니다.</p>
      <p><button class="btn" onclick="doAuth()">휴대폰 본인인증</button> <button class="btn ghost sm" onclick="SB.auth.signOut().then(stepAuth)">다른 계정으로 로그인</button></p>
      <div id="u_msg"></div>`;
  };
  window.sendOtp = async function () {
    const email = $('l_email').value.trim();
    if (!/^\S+@\S+\.\S+$/.test(email)) return msg('이메일 주소를 확인하세요.');
    const { error } = await sb.auth.signInWithOtp({ email, options: { shouldCreateUser: true } });
    if (error) return msg(error.message);
    $('l_codeRow').classList.remove('hide'); msg('인증 코드를 보냈습니다. 메일함을 확인하세요.', 'b-ok');
  };
  window.verifyOtp = async function () {
    const { error } = await sb.auth.verifyOtp({ email: $('l_email').value.trim(), token: $('l_code').value.trim(), type: 'email' });
    if (error) return msg('코드가 맞지 않거나 만료되었습니다.');
    stepAuth();
  };

  window.doAuth = async function () {
    try {
      // 이미 본인인증을 마친 계정이면 바로 다음 단계
      const st = await fn('verify-identity', { check: true });
      if (st.verified) return afterIdentity(st);

      if (!window.PortOne || !C.portoneStoreId || !C.portoneChannelKey) return msg('본인인증 설정(config.js의 포트원 값)이 비어 있습니다.');
      const id = 'iv-' + crypto.randomUUID();
      const res = await PortOne.requestIdentityVerification({
        storeId: C.portoneStoreId,
        identityVerificationId: id,
        channelKey: C.portoneChannelKey,
        redirectUrl: location.href.split('#')[0] + '#saeng'
      });
      if (res && res.code) return msg(res.message || '본인인증이 취소되었습니다.');
      afterIdentity(await fn('verify-identity', { identityVerificationId: id }));
    } catch (e) { msg(e.message); }
  };
  function afterIdentity(st) {
    if (st.hasRecord) { msg('이미 올린 자료가 있습니다. 내 자료함에서 수정해 주세요.', 'b-warn'); return; }
    U.name = st.name || ''; // 개인정보 필터용으로 화면에서만 사용, 서버에 저장하지 않음
    $('userState').textContent = '본인인증 완료';
    stepInput();
  }

  /* ---------- 5단계: 저장 (서버에서 개인정보 재필터 + 위조 검사) ---------- */
  const toB64 = f => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result.split(',')[1]); r.onerror = no; r.readAsDataURL(f); });
  window.finish = async function (withCert) {
    const body = { ...U.data };
    if (withCert) {
      const f = $('u_cert').files[0];
      if (!f || !$('u_cname').value.trim()) return msg('합격증 이미지와 이름을 입력하세요.');
      if (f.size > 6 * 1024 * 1024) return msg('이미지는 6MB 이하만 올릴 수 있습니다.');
      body.cert = { image: await toB64(f), mime: f.type, name: $('u_cname').value.trim() };
    }
    msg('저장 중입니다…', 'b-info');
    try {
      const r = await fn('submit-record', body);
      U = {}; setStep(5);
      $('u_body').innerHTML = `<p class="badge b-ok">저장 완료</p>
        <p>${r.cert === 'verified' ? '합격 인증이 완료되었습니다.' : r.cert === 'review' ? '인증 검토 중입니다. 운영자 검토가 끝나기 전까지는 미인증 자료로 반영됩니다.' : '미인증 자료로 저장되었습니다.'}</p>
        <button class="btn" onclick="openMy()">내 자료함 보기</button>`;
      renderStats();
    } catch (e) { msg(e.message); }
  };

  /* ---------- 내 자료함 ---------- */
  window.renderMy = async function () {
    if (!$('my_out')) return;
    const user = await refreshUser();
    if (!user) { $('my_out').innerHTML = '<p class="muted">로그인하면 내가 올린 자료를 볼 수 있습니다. "합격생 자료 기부" 탭에서 로그인하세요.</p>'; if (!$('u_body').innerHTML) stepAgree(); return; }
    let m;
    try { m = (await fn('my-record', {}, 'POST')).record; } catch (e) { $('my_out').innerHTML = `<p class="badge b-bad">${esc(e.message)}</p>`; return; }
    if (!m) { $('my_out').innerHTML = '<p class="muted">올린 자료가 없습니다.</p>'; if (!$('u_body').innerHTML) stepAgree(); return; }
    const badge = { verified: '<span class="badge b-ok">합격 인증</span>', review: '<span class="badge b-info">인증 검토 중</span>', fraud: '<span class="badge b-bad">인증 취소 (위조 확정)</span>', rejected: '<span class="badge b-bad">인증 반려</span>' }[m.cert] || '<span class="badge b-warn">미인증</span>';
    $('my_out').innerHTML = `<p>${badge} · 등록일 ${m.created_at.slice(0, 10)}</p>
      <table><tr><th>계열</th><td>${esc(m.major)}</td></tr><tr><th>전형</th><td>${esc(m.adm)}</td></tr><tr><th>입학 연도</th><td>${m.year}</td></tr>
      <tr><th>합격 대학 그룹</th><td>${(m.unis || []).map(esc).join(', ')}</td></tr><tr><th>내신 평균</th><td>${m.grade ? m.grade + ' (' + m.gsys + '등급제)' : '-'}</td></tr></table>
      <h3>활동</h3><table><tr><th>과목</th><th>탐구 주제</th></tr>${m.activities.map(a => `<tr><td>${esc(a.subj)}</td><td>${esc(a.topic)}</td></tr>`).join('')}</table>
      ${m.raw ? `<h3>원문 (본인만 볼 수 있음)</h3><div class="card" style="white-space:pre-wrap">${esc(m.raw)}</div>` : ''}
      ${m.flags && m.flags.length ? `<div class="notice">검토 사유: ${m.flags.map(esc).join(' / ')}</div>` : ''}
      <p><button class="btn ghost sm" onclick="editMy()">수정하기</button> <button class="btn red sm" onclick="delMy()">삭제하기</button> <button class="btn ghost sm" onclick="SB.auth.signOut().then(renderMy)">로그아웃</button></p>
      <p class="muted">다른 사용자와 외부에서는 이 자료를 볼 수 없습니다. AI 추천에는 과목·주제 키워드만 쓰입니다.</p>`;
    $('u_body').innerHTML = '<p class="muted">이미 자료를 올렸습니다. 한 사람당 1건만 올릴 수 있으며, 내 자료함에서 수정할 수 있습니다.</p>'; setStep(5);
  };
  window.delMy = async function () {
    if (!confirm('자료를 삭제할까요? 삭제하면 추천 통계에서도 즉시 빠집니다. 재업로드는 1회만 가능합니다.')) return;
    try { await fn('my-record', { action: 'delete' }); $('u_body').innerHTML = ''; renderMy(); renderStats(); } catch (e) { alert(e.message); }
  };
  window.editMy = async function () {
    // 수정 = 기존 자료 삭제 후 같은 본인인증으로 다시 입력 (재업로드 횟수는 차감하지 않음)
    if (!confirm('수정하면 기존 자료를 지우고 다시 입력합니다. 합격 인증도 다시 해야 합니다. 계속할까요?')) return;
    try { await fn('my-record', { action: 'delete', edit: true }); const st = await fn('verify-identity', { check: true }); U = { name: st.name || '' }; document.querySelector('[data-s=s3]').click(); stepInput(); } catch (e) { alert(e.message); }
  };

  /* ---------- AI 탐구 주제 추천 ---------- */
  window.recommend = async function () {
    $('a_out').innerHTML = '<p class="muted">합격생 데이터를 분석하고 있습니다…</p>';
    try {
      const r = await fn('recommend', { major: $('a_major').value, subj: $('a_subj').value });
      if (r.insufficient) { $('a_out').innerHTML = `<div class="notice">아직 이 조건의 자료가 <b>${r.n}건</b>뿐이라 추천하지 않습니다. 특정인의 자료가 드러나지 않도록 5건 이상일 때만 추천합니다.</div>`; return; }
      const tot = r.subjects.reduce((a, b) => a + b.w, 0) || 1;
      $('a_out').innerHTML = `<div class="card" style="background:#fbfaff"><h3>${esc($('a_major').value)} 합격생 탐구 경향</h3>
        <p class="muted">근거: <span class="badge b-ok">인증 ${r.verified}건</span> <span class="badge b-warn">미인증 ${r.unverified}건</span> · 인증 가중치 1.0, 미인증 0.3${r.verified < 5 ? ' · <b>인증 자료가 적어 참고용입니다</b>' : ''}</p>
        ${r.subjects.slice(0, 5).map(x => `<div style="margin:6px 0">${esc(x.subj)} <span class="muted">${Math.round(x.w / tot * 100)}%</span><div class="bar"><i style="width:${x.w / tot * 100}%"></i></div></div>`).join('')}
        <h3>추천 탐구 방향</h3><ul>${r.ideas.map(i => `<li><b>${esc(i.subj)}</b> · ${esc(i.text)}</li>`).join('')}</ul>
        <p class="muted">이 추천은 활동의 출발점입니다. 생기부 문장은 선생님이 활동을 보고 직접 씁니다. 남은 오늘 이용 횟수: ${r.remaining}</p></div>`;
    } catch (e) { $('a_out').innerHTML = `<p class="badge b-bad">${esc(e.message)}</p>`; }
  };

  /* ---------- 등록 현황 · 진단 보정 ---------- */
  let statCache = null;
  window.getStats = async function () {
    if (statCache) return statCache;
    const { data, error } = await sb.rpc('public_stats');
    if (error) return { total: 0, verified: 0, byMajor: {} };
    return (statCache = data);
  };
  const calCache = {};
  window.calib = async function (major, group) {
    const k = major + '|' + group;
    if (k in calCache) return calCache[k];
    const { data } = await sb.rpc('grade_calibration', { p_major: major, p_group: group });
    return (calCache[k] = data && data.n >= 5 ? data : null);
  };

  /* ---------- 대회·제도 ---------- */
  let contests = [];
  async function loadContests() {
    const { data } = await sb.from('contests').select('*').eq('status', 'approved').order('due', { ascending: true }).limit(500);
    contests = (data || []).map((x, i) => ({ t: x.title, type: x.type, field: x.field, tg: x.target, due: x.due, host: x.host || '-', record: x.record_note || '확인 필요', paid: x.paid, src: x.source === 'ai' ? 'AI 수집' : '사용자 제보', url: x.url, id: x.id, i: Date.parse(x.created_at) }));
    renderC();
  }
  window.renderC = function () {
    let L = contests.slice();
    const ft = $('f_type').value, ff = $('f_field').value, fg = $('f_tg').value;
    L = L.filter(x => (!ft || x.type === ft) && (!ff || x.field === ff) && (!fg || x.tg === fg) && (!$('f_open').checked || dday(x.due) !== '마감'));
    L.sort($('f_sort').value === 'd' ? (a, b) => a.due.localeCompare(b.due) : (a, b) => b.i - a.i);
    $('c_list').innerHTML = L.length ? L.map(x => { const dd = dday(x.due); return `<div class="card"><div class="row" style="align-items:center"><div style="flex:3"><h3 style="margin:0"><a href="${esc(x.url)}" target="_blank" rel="noopener nofollow" style="color:inherit;text-decoration:none">${esc(x.t)}</a> ${x.paid ? '<span class="badge b-bad">유료·광고</span>' : ''}</h3>
      <p class="muted" style="margin:4px 0">${esc(x.type)} · ${esc(x.field)} · ${esc(x.tg)} · 주최 ${esc(x.host)} · 마감 ${x.due} · 출처: ${x.src} · <a href="${esc(x.url)}" target="_blank" rel="noopener nofollow" style="color:var(--ac)">원문 보기</a></p>
      <span class="badge b-info">생기부: ${esc(x.record)}</span></div>
      <div style="text-align:right"><span class="big" style="font-size:22px;color:${dd === '마감' ? '#9a9a9a' : /^D-[0-7]$|D-DAY/.test(dd) ? 'var(--bad)' : '#111'}">${dd}</span><br><button class="btn ghost sm" onclick="reportContest('${x.id}')">신고</button></div></div></div>`; }).join('') : '<div class="card muted">조건에 맞는 항목이 없습니다.</div>';
  };
  window.reportContest = async function (id) {
    const reason = prompt('신고 사유를 적어 주세요. (마감됨, 정보 오류, 광고 등)'); if (!reason) return;
    try { await fn('submit-contest', { report: id, reason }); alert('신고가 접수되었습니다.'); } catch (e) { alert(e.message); }
  };
  window.submitContest = async function () {
    const t = $('n_title').value.trim(), u = $('n_url').value.trim(), d = $('n_due').value;
    if (!t || !/^https?:\/\/.+\..+/.test(u) || !d) { $('n_out').innerHTML = '<p class="badge b-bad">이름, 올바른 원문 링크, 마감일은 필수입니다.</p>'; return; }
    try {
      const r = await fn('submit-contest', { title: t, url: u, type: $('n_type').value, field: $('n_field').value, target: $('n_tg').value, due: d, paid: $('n_paid').checked });
      $('n_out').innerHTML = `<p class="badge ${r.duplicate ? 'b-warn' : 'b-ok'}">${r.duplicate ? '이미 등록되었거나 검토 중인 항목입니다.' : '제보가 접수되었습니다. 운영자 승인 후 게시됩니다.'}</p>`;
    } catch (e) { $('n_out').innerHTML = `<p class="badge b-bad">${esc(e.message)}</p>`; }
  };
  window.approveAll = () => {};

  /* ---------- 성적 기록 · 마이페이지 (서버 저장) ---------- */
  Object.assign(window.GR, {
    live: true,
    async needLogin() { const { data: { user } } = await sb.auth.getUser(); return !user; },
    loginHTML: () => `<div class="gate"><h2>로그인이 필요합니다</h2>
      <p class="muted">성적 기록을 계정에 안전하게 저장하려면 이메일로 로그인하세요. 다른 기기에서도 볼 수 있습니다.</p>
      <label>이메일</label><input id="mg_em" type="email" autocomplete="email">
      <div id="mg_cr" class="hide"><label>인증 코드</label><input id="mg_code" maxlength="6" inputmode="numeric"></div>
      <p><button class="btn" id="mg_btn" onclick="myLogin()">코드 받기</button></p><p class="muted" id="mg_msg"></p></div>`,
    async list() { const { data, error } = await sb.from('grades').select('*').order('created_at'); if (error) throw new Error(error.message); return data.map(r => ({ ...r, grade: +r.grade, pct: r.pct == null ? null : +r.pct })); },
    async add(recs) { const { error } = await sb.from('grades').insert(recs.map(r => ({ kind: r.kind, y: r.y, s: r.s, e: r.e, subj: String(r.subj).slice(0, 30), grade: r.grade, sys: r.sys, pct: r.pct, units: r.units }))); if (error) throw new Error('저장하지 못했습니다: ' + error.message); },
    async del(id) { const { error } = await sb.from('grades').delete().eq('id', id); if (error) alert(error.message); },
    async clear() { const { data: { user } } = await sb.auth.getUser(); if (user) await sb.from('grades').delete().eq('user_id', user.id); },
    async account() {
      const { data: { user } } = await sb.auth.getUser();
      let identity = false, record = null;
      try { identity = (await fn('verify-identity', { check: true })).verified; } catch (e) {}
      try { const r = (await fn('my-record', {})).record; if (r) record = { cert: r.cert, major: r.major, created: r.created_at }; } catch (e) {}
      return { mode: 'live', email: user.email, since: user.created_at, identity, record };
    },
    async logout() { await sb.auth.signOut(); go('home'); },
    async withdraw() {
      if (!confirm('탈퇴하면 성적 기록, 합격생 자료, 본인인증 정보가 모두 즉시 삭제됩니다. 되돌릴 수 없습니다. 계속할까요?')) return;
      try { await fn('delete-account', {}); await sb.auth.signOut(); alert('탈퇴가 완료되었습니다.'); go('home'); } catch (e) { alert(e.message); }
    }
  });
  let mgSent = false;
  window.myLogin = async function () {
    const em = $('mg_em').value.trim();
    if (!/^\S+@\S+\.\S+$/.test(em)) { $('mg_msg').textContent = '이메일 주소를 확인하세요.'; return; }
    if (!mgSent) {
      const { error } = await sb.auth.signInWithOtp({ email: em, options: { shouldCreateUser: true } });
      if (error) { $('mg_msg').textContent = error.message; return; }
      mgSent = true; $('mg_cr').classList.remove('hide'); $('mg_btn').textContent = '로그인';
      $('mg_msg').textContent = '메일로 받은 6자리 코드를 입력하세요.';
    } else {
      const { error } = await sb.auth.verifyOtp({ email: em, token: $('mg_code').value.trim(), type: 'email' });
      if (error) { $('mg_msg').textContent = '코드가 맞지 않거나 만료되었습니다.'; return; }
      mgSent = false; renderMyPage();
    }
  };

  loadContests();
  renderStats();
})();
