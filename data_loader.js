/* ============================================================
   wavSMiTH Portfolio — data_loader.js
   CSV 파일을 fetch로 읽어 각 패널을 동적 렌더링합니다.
   - SFX / BGM / Career 세 가지 렌더러 포함
   - KR / EN 두 언어 모두 최초 1회 로드, 전환은 즉시 재렌더링
   ============================================================ */

(function () {

  // ── CSV 파일 경로 정의 ──────────────────────────────────────
  const CSV_FILES = {
    sfx:    { en: 'Portfolio_csv/wavsmith_website_PortfolioChart - SOUND FX EN.csv',
              kr: 'Portfolio_csv/wavsmith_website_PortfolioChart - SOUND FX KR.csv' },
    bgm:    { en: 'Portfolio_csv/wavsmith_website_PortfolioChart - BGM EN.csv',
              kr: 'Portfolio_csv/wavsmith_website_PortfolioChart - BGM KR.csv' },
    career: { en: 'Portfolio_csv/wavsmith_website_PortfolioChart - CAREER EN.csv',
              kr: 'Portfolio_csv/wavsmith_website_PortfolioChart - CAREER KR.csv' },
  };

  // 로드된 데이터 캐시 (최초 fetch 이후 재요청 없이 사용)
  const cache = { sfx: {}, bgm: {}, career: {} };

  // ── 유틸: CSV 파싱 ──────────────────────────────────────────
  function parseCSV(text, requiredHeaders) {
    const input = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    const records = [];
    let row = [];
    let field = '';
    let quoted = false;
    let closedQuote = false;

    function finishField() {
      row.push(field);
      field = '';
      closedQuote = false;
    }

    function finishRecord() {
      finishField();
      if (row.some(value => value.trim() !== '')) records.push(row);
      row = [];
    }

    for (let i = 0; i < input.length; i++) {
      const ch = input[i];
      if (quoted) {
        if (ch === '"' && input[i + 1] === '"') { field += '"'; i++; }
        else if (ch === '"') { quoted = false; closedQuote = true; }
        else field += ch;
      } else if (ch === ',') {
        finishField();
      } else if (ch === '\n') {
        finishRecord();
      } else if (closedQuote) {
        if (ch !== ' ' && ch !== '\t') throw new Error('Unexpected character after quoted CSV field');
      } else if (ch === '"' && field.trim() === '') {
        field = '';
        quoted = true;
      } else {
        field += ch;
      }
    }
    if (quoted) throw new Error('Unclosed quoted CSV field');
    finishRecord();

    const headers = (records.shift() || []).map(h => h.trim());
    if (!requiredHeaders.every(h => headers.includes(h))) throw new Error('Missing required CSV headers');
    return records.map(values => Object.fromEntries(headers.map((h, i) => [h, (values[i] ?? '').trim()])));
  }

  // ── 유틸: YouTube ID 추출 ───────────────────────────────────
  function parseYouTubeTime(value) {
    if (value === null) return null;
    const text = value.trim();
    const parts = text.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/i);
    let seconds;
    if (/^\d+$/.test(text)) {
      seconds = Number(text);
    } else if (text && parts) {
      seconds = Number(parts[1] || 0) * 3600 + Number(parts[2] || 0) * 60 + Number(parts[3] || 0);
    } else {
      return null;
    }
    return Number.isSafeInteger(seconds) ? seconds : null;
  }

  function parseYouTubeLink(value) {
    if (!value) return null;
    let url;
    try {
      url = new URL(value.trim().replace(/&amp;/gi, '&'));
    } catch {
      return null;
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;

    const host = url.hostname.toLowerCase();
    const path = url.pathname.split('/').filter(Boolean);
    const params = url.searchParams;
    let id;
    if (host === 'youtu.be' || host === 'www.youtu.be') {
      if (path.length === 1) id = path[0];
    } else if (['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com'].includes(host)) {
      if (path.length === 1 && path[0] === 'watch') id = params.get('v');
      if (path.length === 2 && ['embed', 'shorts', 'live'].includes(path[0])) id = path[1];
    } else if (['youtube-nocookie.com', 'www.youtube-nocookie.com'].includes(host)) {
      if (path.length === 2 && path[0] === 'embed') id = path[1];
    }
    if (!id || !/^[A-Za-z0-9_-]{11}$/.test(id)) return null;

    const hash = new URLSearchParams(url.hash.slice(1));
    const start = parseYouTubeTime(params.get('start')) ?? parseYouTubeTime(params.get('t'))
      ?? parseYouTubeTime(hash.get('start')) ?? parseYouTubeTime(hash.get('t'));
    const end = parseYouTubeTime(params.get('end')) ?? parseYouTubeTime(hash.get('end'));
    return { id, start, end: end !== null && end > (start ?? 0) ? end : null };
  }

  // ── 유틸: YouTube iframe 엘리먼트 생성 ─────────────────────
  function createIframe(video, isShorts) {
    const wrapper = document.createElement('div');
    wrapper.className = isShorts ? 'yt-wrapper shorts-ratio' : 'yt-wrapper';
    const iframe = document.createElement('iframe');
    iframe.referrerPolicy = 'strict-origin-when-cross-origin';
    iframe.loading = 'lazy';
    const embed = new URL('https://www.youtube.com/embed/' + video.id);
    if (video.start !== null) embed.searchParams.set('start', String(video.start));
    if (video.end !== null) embed.searchParams.set('end', String(video.end));
    iframe.src = embed.href;
    iframe.frameBorder = '0';
    iframe.allowFullscreen = true;
    if (!isShorts) { iframe.width = '100%'; iframe.height = '100%'; }
    wrapper.appendChild(iframe);
    return wrapper;
  }

  // ── 유틸: yt-folder 엘리먼트 생성 ──────────────────────────
  function createFolder(titleText, isOpen) {
    const folder = document.createElement('div');
    folder.className = 'yt-folder' + (isOpen ? ' open' : '');

    const titleEl = document.createElement('div');
    titleEl.className = 'yt-folder-title';
    titleEl.textContent = titleText;
    // 클릭 이벤트는 script.js의 content-panel 이벤트 위임이 담당

    const wrapper = document.createElement('div');
    wrapper.className = 'folder-content-wrapper';

    folder.appendChild(titleEl);
    folder.appendChild(wrapper);
    return { folder, wrapper };
  }

  // ══════════════════════════════════════════════════════════
  // 렌더러 1: SFX 패널
  // ══════════════════════════════════════════════════════════
  function renderSFX(rows) {
    const container = document.getElementById('tracklist-sfx');
    if (!container) return;
    container.innerHTML = '';

    const visible = rows.filter(r => r.visible === 'TRUE');
    visible.sort((a, b) => Number(a.order) - Number(b.order));

    // 폴더별로 그룹핑
    const folderMap = new Map();
    const folderOrder = [];
    visible.forEach(row => {
      const folderName = row.folder;
      if (!folderMap.has(folderName)) {
        folderMap.set(folderName, []);
        folderOrder.push(folderName);
      }
      folderMap.get(folderName).push(row);
    });

    folderOrder.forEach(folderName => {
      const items = folderMap.get(folderName);
      const isRandomPool = items[0].group_type === 'random_pool';

      const { folder, wrapper } = createFolder(folderName, true);
      const content = document.createElement('div');
      content.className = 'folder-content';

      if (isRandomPool) {
        // Ambience: 셔플 후 5개만 선택
        const shuffled = [...items];
        for (let i = shuffled.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
        }
        shuffled.slice(0, 5).forEach(row => {
          const video = parseYouTubeLink(row.url);
          if (!video) return;
          const item = document.createElement('div');
          item.className = 'yt-item';
          const title = document.createElement('h4');
          title.className = 'yt-song-title';
          title.textContent = row.title;
          item.appendChild(title);
          item.appendChild(createIframe(video, false));
          content.appendChild(item);
        });
      } else {
        // normal: 전체 표시
        items.forEach(row => {
          const video = parseYouTubeLink(row.url);
          if (!video) return;
          const item = document.createElement('div');
          item.className = 'yt-item';
          const title = document.createElement('h4');
          title.className = 'yt-song-title';
          title.textContent = row.title;
          item.appendChild(title);
          item.appendChild(createIframe(video, false));
          content.appendChild(item);
        });
      }

      wrapper.appendChild(content);
      container.appendChild(folder);
    });
  }

  // ══════════════════════════════════════════════════════════
  // 렌더러 2: BGM 패널
  // ══════════════════════════════════════════════════════════
  function renderBGM(rows) {
    const container = document.getElementById('tracklist-bgm');
    if (!container) return;
    container.innerHTML = '';

    const visible = rows.filter(r => r.visible === 'TRUE');
    visible.sort((a, b) => Number(a.order) - Number(b.order));

    // 프로젝트별 그룹핑 (같은 company+project → 하나의 폴더)
    const folderMap = new Map();
    const folderOrder = [];
    visible.forEach(row => {
      const key = `${row.company}|||${row.project}`;
      if (!folderMap.has(key)) {
        folderMap.set(key, []);
        folderOrder.push(key);
      }
      folderMap.get(key).push(row);
    });

    folderOrder.forEach(key => {
      const items = folderMap.get(key);
      const firstRow = items[0];
      const isShorts = firstRow.group_type === 'shorts';

      // 폴더 타이틀: "company · project" 형태
      let folderTitle = '';
      if (firstRow.company && firstRow.project) {
        folderTitle = `${firstRow.company} · ${firstRow.project}`;
      } else {
        folderTitle = firstRow.company || firstRow.project || 'Unknown';
      }

      const { folder, wrapper } = createFolder(folderTitle, true);

      if (isShorts) {
        // Shorts: 가로 스크롤 레이아웃
        const innerWrapper = document.createElement('div');
        innerWrapper.className = 'shorts-inner-wrapper';

        const nav = document.createElement('div');
        nav.className = 'shorts-nav';
        nav.setAttribute('onclick', 'event.stopPropagation()');
        nav.innerHTML = `
          <button type="button" class="shorts-nav-btn" onclick="scrollShorts(this,-1)" title="Previous">‹</button>
          <button type="button" class="shorts-nav-btn" onclick="scrollShorts(this,1)" title="Next">›</button>
        `;

        const content = document.createElement('div');
        content.className = 'folder-content horizontal-scroll';

        items.forEach(row => {
          const video = parseYouTubeLink(row.url);
          if (!video) return;
          const item = document.createElement('div');
          item.className = 'yt-item shorts-item';
          item.appendChild(createIframe(video, true));
          content.appendChild(item);
        });

        innerWrapper.appendChild(nav);
        innerWrapper.appendChild(content);
        wrapper.appendChild(innerWrapper);
      } else {
        // Normal: 세로 목록
        const content = document.createElement('div');
        content.className = 'folder-content';

        items.forEach(row => {
          const video = parseYouTubeLink(row.url);
          if (!video) return;
          const item = document.createElement('div');
          item.className = 'yt-item';
          const title = document.createElement('h4');
          title.className = 'yt-song-title';
          title.textContent = row.title;
          item.appendChild(title);
          item.appendChild(createIframe(video, false));
          content.appendChild(item);
        });

        wrapper.appendChild(content);
      }

      container.appendChild(folder);
    });
  }

  // ══════════════════════════════════════════════════════════
  // 렌더러 3: Career 패널
  // ══════════════════════════════════════════════════════════
  function renderCareer(rows) {
    const timelineContainer = document.getElementById('career-timeline-list');
    const projectContainer  = document.getElementById('career-project-grid');
    if (!timelineContainer || !projectContainer) return;

    timelineContainer.innerHTML = '';
    projectContainer.innerHTML  = '';

    const visible = rows.filter(r => r.visible === 'TRUE');
    visible.sort((a, b) => Number(a.order) - Number(b.order));

    visible.forEach(row => {
      if (row.item_type === 'timeline') {
        // 타임라인 항목
        const li = document.createElement('li');
        li.className = 'career-item';
        li.innerHTML = `
          <span class="career-year">${row.period}</span>
          <div class="career-detail">
            <strong>${row.title}</strong>
            <span>${row.description}</span>
          </div>
        `;
        timelineContainer.appendChild(li);

      } else if (row.item_type === 'project') {
        // 게임 프로젝트 그리드 카드
        const titleAttr = row.project || row.title;
        const altAttr   = row.title;

        const card = document.createElement('div');
        card.className = 'career-grid-item';
        // CSV의 card_style 컬럼으로 배경 및 표시 방식 명시 지정
        if (row.card_style === 'contain-white') {
          card.classList.add('career-grid-item--light');
        } else if (row.card_style === 'contain-black') {
          card.classList.add('career-grid-item--dark');
        }
        card.title = titleAttr;

        const img = document.createElement('img');
        img.src     = row.image_url;
        img.alt     = altAttr;
        img.loading = 'lazy';

        card.appendChild(img);
        projectContainer.appendChild(card);
      }
    });
  }

  // ══════════════════════════════════════════════════════════
  // fetch + 파싱 + 렌더링 통합 실행
  // ══════════════════════════════════════════════════════════
  const categoryHeaders = {
    sfx: ['group_type', 'folder', 'title', 'url', 'order', 'visible'],
    bgm: ['group_type', 'company', 'project', 'title', 'url', 'order', 'visible'],
    career: ['item_type', 'period', 'title', 'description', 'image_url', 'order', 'visible'],
  };
  const renderers = { sfx: renderSFX, bgm: renderBGM, career: renderCareer };

  async function fetchCSV(path, requiredHeaders) {
    const res = await fetch(path);
    if (!res.ok) throw new Error('CSV request failed (' + res.status + '): ' + path);
    return parseCSV(await res.text(), requiredHeaders);
  }

  function renderCategory(category, lang) {
    const entry = cache[category][lang];
    if (entry && !entry.failed) {
      renderers[category](entry.rows);
      return;
    }

    const isCareer = category === 'career';
    const primary = document.getElementById(isCareer ? 'career-timeline-list' : 'tracklist-' + category);
    const projects = isCareer ? document.getElementById('career-project-grid') : null;
    if (projects) projects.textContent = '';
    if (!primary) return;
    primary.textContent = '';
    const status = document.createElement(isCareer ? 'li' : 'p');
    status.setAttribute('role', 'status');
    const isKorean = lang === 'kr';
    status.textContent = entry?.failed
      ? (isKorean ? '목록을 불러오지 못했습니다. 페이지를 새로고침해 주세요.' : 'Could not load this list. Refresh the page to try again.')
      : (isKorean ? '목록을 불러오는 중입니다.' : 'Loading this list.');
    primary.appendChild(status);
  }

  async function loadCategory(category, lang, path) {
    try {
      cache[category][lang] = { rows: await fetchCSV(path, categoryHeaders[category]) };
    } catch (err) {
      cache[category][lang] = { failed: true };
      console.error('[data_loader] CSV load failed:', path, err);
    }
    if (getCurrentLang() === lang) renderCategory(category, lang);
  }

  async function loadAll() {
    renderAll(getCurrentLang());
    await Promise.allSettled(Object.entries(CSV_FILES).flatMap(([category, paths]) =>
      Object.entries(paths).map(([lang, path]) => loadCategory(category, lang, path))
    ));
  }

  function getCurrentLang() {
    const activeBtn = document.querySelector('.lang-btn.active');
    return (activeBtn?.dataset.lang === 'en') ? 'en' : 'kr';
  }

  // 외부에서 호출 가능한 재렌더링 함수 (언어 전환 시 script.js가 호출)
  function renderAll(lang) {
    const selected = lang === 'en' ? 'en' : 'kr';
    Object.keys(CSV_FILES).forEach(category => renderCategory(category, selected));
  }

  // 전역 노출
  window.portfolioLoader = { renderAll };

  // DOM 준비 후 실행
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', loadAll);
  } else {
    loadAll();
  }

})();
