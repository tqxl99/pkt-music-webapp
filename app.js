(() => {
  const tg = window.Telegram && window.Telegram.WebApp ? window.Telegram.WebApp : null;
  if (tg) {
    tg.ready();
    tg.expand();
  }

  const state = {
    me: null,
    genres: [],
    artists: [],
    playlists: [],
    ownerFilter: "ALL",
    currentPlaylist: null,
    currentPlaylistItems: [],
    selectedItemSongIds: new Set(),
    songs: [],
    songsTotal: 0,
    songsOffset: 0,
    songCache: new Map(),
    currentFilterIds: new Set(),
    selectedSongIds: new Set(),
    showCheckedOnly: false,
    randomGenreIds: new Set(),
    randomArtists: new Set(),
  };

  function showToast(msg) {
    const el = document.getElementById("toast");
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => el.classList.add("hidden"), 2800);
  }

  async function apiFetch(path, options = {}) {
    let base = (window.API_BASE || "").trim().replace(/\/+$/, "");
    if (base && !/^https?:\/\//i.test(base)) {
      base = `https://${base}`;
    }
    const headers = {
      "Content-Type": "application/json",
      "ngrok-skip-browser-warning": "1",
      "X-Telegram-Init-Data": tg ? tg.initData : "",
      ...(options.headers || {}),
    };
    const resp = await fetch(`${base}${path}`, { ...options, headers });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      throw new Error(data.detail || `Request failed (${resp.status})`);
    }
    return data;
  }

  function fmtDuration(sec) {
    const s = Math.max(0, Number(sec || 0));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${m}:${String(r).padStart(2, "0")}`;
  }

  function openModal(title, bodyHtml, onConfirm) {
    const backdrop = document.getElementById("modal-backdrop");
    document.getElementById("modal-title").textContent = title;
    const bodyEl = document.getElementById("modal-body");
    bodyEl.innerHTML = bodyHtml;
    backdrop.classList.remove("hidden");

    const close = () => backdrop.classList.add("hidden");
    document.getElementById("modal-cancel").onclick = close;
    document.getElementById("modal-confirm").onclick = async () => {
      try {
        await onConfirm(bodyEl);
        close();
      } catch (err) {
        showToast(err.message);
      }
    };
  }

  // ---------- Tabs ----------
  function setupTabs() {
    document.querySelectorAll(".tab-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tab = btn.dataset.tab;
        document.querySelectorAll(".tab-btn").forEach((b) => b.classList.toggle("active", b === btn));
        document.querySelectorAll(".tab-panel").forEach((p) => {
          p.classList.toggle("active", p.id === `tab-${tab}`);
        });
        updateJumpControlsVisibility();
      });
    });
  }

  function getActiveScrollList() {
    const activeTab = document.querySelector(".tab-panel.active");
    if (!activeTab) return null;
    if (activeTab.id === "tab-songs") return document.getElementById("songs-scroll-list");
    if (activeTab.id === "tab-playlists") {
      const detail = document.getElementById("playlist-detail-view");
      if (detail && !detail.classList.contains("hidden")) {
        return document.getElementById("detail-items");
      }
      return document.getElementById("playlists-container");
    }
    return null;
  }

  function updateJumpControlsVisibility() {
    const el = getActiveScrollList();
    const box = document.getElementById("jump-controls");
    if (!box) return;
    if (!el) {
      box.classList.add("hidden");
      return;
    }
    const scrollable = el.scrollHeight > el.clientHeight + 120;
    box.classList.toggle("hidden", !scrollable);
  }

  function setupJumpControls() {
    document.getElementById("btn-jump-top").addEventListener("click", () => {
      const el = getActiveScrollList();
      if (el) el.scrollTo({ top: 0, behavior: "smooth" });
    });
    document.getElementById("btn-jump-bottom").addEventListener("click", () => {
      const el = getActiveScrollList();
      if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    });
    window.addEventListener("resize", updateJumpControlsVisibility);
  }

  // ---------- Playlists ----------
  function setupPlaylistFilters() {
    const startParam = tg?.initDataUnsafe?.start_param || "";
    if (startParam === "PT" || startParam === "KT") {
      state.ownerFilter = startParam;
    }

    document.querySelectorAll("#owner-filter .pill").forEach((pill) => {
      pill.classList.toggle("active", pill.dataset.owner === state.ownerFilter);
      pill.addEventListener("click", () => {
        state.ownerFilter = pill.dataset.owner;
        document.querySelectorAll("#owner-filter .pill").forEach((p) => p.classList.toggle("active", p === pill));
        renderPlaylists();
      });
    });

    document.getElementById("btn-refresh-playlists").addEventListener("click", loadPlaylists);
    document.getElementById("btn-new-playlist").addEventListener("click", promptCreateEmptyPlaylist);
    document.getElementById("btn-back-playlists").addEventListener("click", () => {
      state.currentPlaylist = null;
      document.getElementById("playlist-detail-view").classList.add("hidden");
      document.getElementById("playlist-list-view").classList.remove("hidden");
      loadPlaylists();
    });
  }

  function promptCreateEmptyPlaylist() {
    if (!state.me) return;
    const prefixes = state.me.allowed_prefixes || [state.me.user.key];
    const opts = prefixes.map((p) => `<option value="${p}">${p} - ...</option>`).join("");
    openModal(
      "New Playlist",
      `
        <div class="field-group"><label>Prefix</label><select id="empty-pl-prefix">${opts}</select></div>
        <div class="field-group"><label>Playlist Name</label><input id="empty-pl-name" type="text" placeholder="My Playlist" /></div>
      `,
      async (body) => {
        const prefix = body.querySelector("#empty-pl-prefix").value;
        const name = body.querySelector("#empty-pl-name").value.trim();
        if (!name) throw new Error("Playlist name is required");
        const res = await apiFetch("/api/playlists", {
          method: "POST",
          body: JSON.stringify({ prefix, name, song_ids: [] }),
        });
        showToast(`Created ${res.playlist.name}`);
        await loadPlaylists();
        await openPlaylistDetail(res.playlist.id);
      }
    );
  }

  async function loadPlaylists() {
    state.playlists = await apiFetch("/api/playlists");
    renderPlaylists();
  }

  function renderPlaylists() {
    const container = document.getElementById("playlists-container");
    container.innerHTML = "";
    const filtered = state.playlists.filter(
      (pl) => state.ownerFilter === "ALL" || pl.owner_key === state.ownerFilter
    );

    if (!filtered.length) {
      container.innerHTML = `<div class="card muted">No playlists found.</div>`;
      return;
    }

    filtered.forEach((pl) => {
      const row = document.createElement("div");
      row.className = "list-item clickable";
      const pinSvg = pl.kind === "default"
        ? `<span class="badge pin" title="Default Genre Playlist"><svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="17" x2="12" y2="22"/><path d="M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1v4.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24Z"/></svg>Default</span>`
        : "";
      const syncBadge = pl.pending_count > 0
        ? `<span class="badge syncing">Syncing ${pl.pending_count}</span>`
        : "";
      const roBadge = !pl.can_edit ? `<span class="badge">Read-only</span>` : "";

      row.innerHTML = `
        <div class="item-main">
          <div class="item-title"></div>
          <div class="item-sub">${pl.item_count} songs</div>
        </div>
        <div class="badges">${syncBadge}${pinSvg}${roBadge}</div>
      `;
      row.querySelector(".item-title").textContent = pl.name;
      row.addEventListener("click", () => openPlaylistDetail(pl.id));
      container.appendChild(row);
    });
    requestAnimationFrame(updateJumpControlsVisibility);
  }

  async function openPlaylistDetail(playlistId) {
    const data = await apiFetch(`/api/playlists/${playlistId}/items`);
    state.currentPlaylist = data.playlist;
    state.currentPlaylistItems = data.items || [];
    state.selectedItemSongIds.clear();

    document.getElementById("playlist-list-view").classList.add("hidden");
    document.getElementById("playlist-detail-view").classList.remove("hidden");

    renderPlaylistDetail(data.playlist, state.currentPlaylistItems);
  }

  function updateDetailSelectionUI() {
    const total = state.currentPlaylistItems.length;
    const selCount = state.selectedItemSongIds.size;
    const countEl = document.getElementById("detail-selected-count");
    if (countEl) countEl.textContent = `${selCount} selected`;

    const remBtn = document.getElementById("btn-remove-selected-items");
    if (remBtn) {
      remBtn.textContent = selCount > 0 ? `Remove (${selCount})` : "Remove";
      remBtn.disabled = selCount === 0;
    }

    const selectAllChk = document.getElementById("detail-select-all");
    if (selectAllChk) {
      selectAllChk.checked = total > 0 && selCount === total;
      selectAllChk.indeterminate = selCount > 0 && selCount < total;
    }
  }

  function renderPlaylistDetail(pl, items) {
    document.getElementById("detail-title").textContent = pl.name;
    const syncNote = pl.pending_count > 0 ? ` | Syncing ${pl.pending_count} songs` : "";
    document.getElementById("detail-meta").textContent = `${pl.item_count} songs${syncNote}`;

    const actions = document.getElementById("detail-actions");
    actions.innerHTML = "";

    const openBtn = document.createElement("button");
    openBtn.className = "btn-primary";
    openBtn.textContent = "Open in Telegram";
    openBtn.onclick = () => {
      if (tg && tg.openTelegramLink) tg.openTelegramLink(pl.telegram_url);
      else window.open(pl.telegram_url, "_blank");
    };
    actions.appendChild(openBtn);

    const copyBtn = document.createElement("button");
    copyBtn.className = "btn-secondary";
    copyBtn.textContent = "Copy Playlist";
    copyBtn.onclick = () => promptCopyPlaylist(pl);
    actions.appendChild(copyBtn);

    if (pl.can_rename_delete) {
      const renBtn = document.createElement("button");
      renBtn.className = "btn-secondary";
      renBtn.textContent = "Rename";
      renBtn.onclick = () => promptRenamePlaylist(pl);
      actions.appendChild(renBtn);

      const delBtn = document.createElement("button");
      delBtn.className = "btn-danger";
      delBtn.textContent = "Delete";
      delBtn.onclick = () => promptDeletePlaylist(pl);
      actions.appendChild(delBtn);
    }

    const selectBar = document.getElementById("detail-select-bar");
    if (pl.can_edit) {
      const remBtn = document.createElement("button");
      remBtn.id = "btn-remove-selected-items";
      remBtn.className = "btn-danger";
      remBtn.textContent = "Remove";
      remBtn.disabled = true;
      remBtn.onclick = () => removeSelectedItems(pl);
      actions.appendChild(remBtn);

      selectBar.classList.remove("hidden");
      const selectAllChk = document.getElementById("detail-select-all");
      selectAllChk.onchange = () => {
        if (selectAllChk.checked) {
          items.forEach((it) => state.selectedItemSongIds.add(it.song_id));
        } else {
          state.selectedItemSongIds.clear();
        }
        document.querySelectorAll("#detail-items input[type='checkbox']").forEach((c) => {
          c.checked = selectAllChk.checked;
        });
        updateDetailSelectionUI();
      };
      updateDetailSelectionUI();
    } else {
      selectBar.classList.add("hidden");
    }

    const listEl = document.getElementById("detail-items");
    listEl.innerHTML = "";
    if (!items.length) {
      listEl.innerHTML = `<div class="card muted">This playlist has no songs yet.</div>`;
      return;
    }

    items.forEach((it, idx) => {
      const row = document.createElement("div");
      row.className = "list-item";
      const statusBadge = it.status === "pending" ? `<span class="badge syncing">Pending</span>` : "";

      if (pl.can_edit) {
        const chk = document.createElement("input");
        chk.type = "checkbox";
        chk.checked = state.selectedItemSongIds.has(it.song_id);
        chk.onchange = () => {
          if (chk.checked) state.selectedItemSongIds.add(it.song_id);
          else state.selectedItemSongIds.delete(it.song_id);
          updateDetailSelectionUI();
        };
        row.appendChild(chk);
      }

      const main = document.createElement("div");
      main.className = "item-main";
      const titleEl = document.createElement("div");
      titleEl.className = "item-title";
      titleEl.textContent = `${idx + 1}. ${it.title}`;
      const subEl = document.createElement("div");
      subEl.className = "item-sub";
      subEl.textContent = `${it.artist || "Unknown Artist"} • ${it.genre_name} • ${fmtDuration(it.duration)}`;
      main.appendChild(titleEl);
      main.appendChild(subEl);
      row.appendChild(main);

      if (statusBadge) {
        const bWrap = document.createElement("div");
        bWrap.className = "badges";
        bWrap.innerHTML = statusBadge;
        row.appendChild(bWrap);
      }
      listEl.appendChild(row);
    });
    requestAnimationFrame(updateJumpControlsVisibility);
  }

  function promptCopyPlaylist(pl) {
    const prefixes = state.me.allowed_prefixes || [state.me.user.key];
    const opts = prefixes.map((p) => `<option value="${p}">${p} - ...</option>`).join("");
    openModal(
      "Copy Playlist",
      `<div class="field-group"><label>Target Prefix</label><select id="copy-prefix">${opts}</select></div>`,
      async (body) => {
        const prefix = body.querySelector("#copy-prefix").value;
        const res = await apiFetch(`/api/playlists/${pl.id}/copy`, {
          method: "POST",
          body: JSON.stringify({ prefix }),
        });
        showToast(`Copied to ${res.playlist.name}`);
        await loadPlaylists();
        await openPlaylistDetail(res.playlist.id);
      }
    );
  }

  function promptRenamePlaylist(pl) {
    const head = `${pl.owner_key} - `;
    const curBase = pl.name.startsWith(head) ? pl.name.slice(head.length) : pl.name;
    openModal(
      "Rename Playlist",
      `<div class="field-group"><label>Name (prefix ${pl.owner_key} - will be kept)</label><input id="rename-input" type="text" /></div>`,
      async (body) => {
        const inp = body.querySelector("#rename-input");
        const name = inp.value.trim();
        if (!name) throw new Error("Name cannot be empty");
        await apiFetch(`/api/playlists/${pl.id}`, {
          method: "PATCH",
          body: JSON.stringify({ name }),
        });
        showToast("Playlist renamed");
        await openPlaylistDetail(pl.id);
      }
    );
    document.getElementById("rename-input").value = curBase;
  }

  function promptDeletePlaylist(pl) {
    openModal(
      "Delete Playlist",
      `<div class="muted">Delete playlist "${pl.name}" and its Telegram topic?</div>`,
      async () => {
        await apiFetch(`/api/playlists/${pl.id}`, { method: "DELETE" });
        showToast("Playlist deleted");
        document.getElementById("btn-back-playlists").click();
      }
    );
  }

  async function removeSelectedItems(pl) {
    const songIds = Array.from(state.selectedItemSongIds);
    if (!songIds.length) return;
    await apiFetch(`/api/playlists/${pl.id}/items`, {
      method: "DELETE",
      body: JSON.stringify({ song_ids: songIds }),
    });
    showToast(`Removed ${songIds.length} song(s)`);
    await openPlaylistDetail(pl.id);
  }

  // ---------- Songs ----------
  function setupSongsTab() {
    let searchTimer = null;
    document.getElementById("song-search").addEventListener("input", () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => loadSongs(true), 280);
    });
    document.getElementById("song-genre-filter").addEventListener("change", () => loadSongs(true));
    document.getElementById("song-artist-filter").addEventListener("change", () => loadSongs(true));
    document.getElementById("btn-load-more-songs").addEventListener("click", () => loadSongs(false));

    document.getElementById("btn-toggle-checked-only").addEventListener("click", () => {
      state.showCheckedOnly = !state.showCheckedOnly;
      document
        .getElementById("btn-toggle-checked-only")
        .classList.toggle("active", state.showCheckedOnly);
      loadSongs(true);
    });

    document.getElementById("btn-clear-song-sel").addEventListener("click", () => {
      state.selectedSongIds.clear();
      if (state.showCheckedOnly) {
        loadSongs(true);
        return;
      }
      document.querySelectorAll("#songs-container input[type='checkbox']").forEach((c) => {
        c.checked = false;
      });
      updateSongsSelectionUI();
    });

    document.getElementById("songs-select-all").addEventListener("change", (evt) => {
      const checked = evt.target.checked;
      state.currentFilterIds.forEach((sid) => {
        if (checked) state.selectedSongIds.add(sid);
        else state.selectedSongIds.delete(sid);
      });
      document.querySelectorAll("#songs-container input[type='checkbox']").forEach((c) => {
        c.checked = checked;
      });
      updateSongsSelectionUI();
      if (checked && state.currentFilterIds.size > state.songs.length) {
        showToast(`Selected all ${state.currentFilterIds.size} matching songs`);
      }
    });

    document.getElementById("btn-create-from-songs").addEventListener("click", () => {
      const prefixes = state.me.allowed_prefixes || [state.me.user.key];
      const opts = prefixes.map((p) => `<option value="${p}">${p} - ...</option>`).join("");
      openModal(
        "Create Playlist",
        `
          <div class="field-group"><label>Prefix</label><select id="new-pl-prefix">${opts}</select></div>
          <div class="field-group"><label>Playlist Name</label><input id="new-pl-name" type="text" placeholder="My Favorites" /></div>
        `,
        async (body) => {
          const prefix = body.querySelector("#new-pl-prefix").value;
          const name = body.querySelector("#new-pl-name").value.trim();
          if (!name) throw new Error("Playlist name is required");
          const res = await apiFetch("/api/playlists", {
            method: "POST",
            body: JSON.stringify({ prefix, name, song_ids: Array.from(state.selectedSongIds) }),
          });
          state.selectedSongIds.clear();
          renderSongsList();
          showToast(`Created ${res.playlist.name}`);
          await loadPlaylists();
        }
      );
    });

    document.getElementById("btn-add-to-existing").addEventListener("click", async () => {
      if (!state.playlists.length) await loadPlaylists();
      const editable = state.playlists.filter((p) => p.can_edit);
      if (!editable.length) {
        showToast("No editable playlists available");
        return;
      }
      const opts = editable.map((p) => `<option value="${p.id}">${p.name} (${p.item_count})</option>`).join("");
      openModal(
        "Add to Playlist",
        `<div class="field-group"><label>Choose Playlist</label><select id="target-pl-select">${opts}</select></div>`,
        async (body) => {
          const plId = Number(body.querySelector("#target-pl-select").value);
          const res = await apiFetch(`/api/playlists/${plId}/items`, {
            method: "POST",
            body: JSON.stringify({ song_ids: Array.from(state.selectedSongIds) }),
          });
          state.selectedSongIds.clear();
          renderSongsList();
          showToast(`Added ${res.added} new song(s)`);
          await loadPlaylists();
        }
      );
    });
  }

  async function loadSongs(reset) {
    if (reset) {
      state.songsOffset = 0;
      state.songs = [];
    }
    const q = document.getElementById("song-search").value.trim();
    const genreId = document.getElementById("song-genre-filter").value;
    const artist = document.getElementById("song-artist-filter").value;

    try {
      if (state.showCheckedOnly) {
        const selectedIds = Array.from(state.selectedSongIds);
        if (!selectedIds.length) {
          state.songsTotal = 0;
          state.songs = [];
          state.songsOffset = 0;
          state.currentFilterIds = new Set();
          renderSongsList();
          return;
        }
        let items = [];
        try {
          const data = await apiFetch("/api/songs/by-ids", {
            method: "POST",
            body: JSON.stringify({ song_ids: selectedIds }),
          });
          items = data.items || [];
          items.forEach((s) => state.songCache.set(s.id, s));
        } catch (err) {
          // Fallback to locally cached songs if server hasn't restarted with /api/songs/by-ids yet
          items = selectedIds
            .map((id) => state.songCache.get(id))
            .filter(Boolean);
          if (!items.length) {
            showToast(`Restart Bot server to load checked songs (${err.message})`);
          }
        }
        if (q) {
          const lq = q.toLowerCase();
          items = items.filter(
            (s) =>
              (s.title || "").toLowerCase().includes(lq) ||
              (s.artist || "").toLowerCase().includes(lq)
          );
        }
        state.songsTotal = items.length;
        state.songs = items;
        state.songsOffset = items.length;
        state.currentFilterIds = new Set(items.map((s) => s.id));
        renderSongsList();
        return;
      }

      const filterParams = new URLSearchParams();
      if (q) filterParams.set("q", q);
      if (genreId) filterParams.set("genre_id", genreId);
      if (artist) filterParams.set("artist", artist);

      const pageParams = new URLSearchParams(filterParams);
      pageParams.set("offset", String(state.songsOffset));
      pageParams.set("limit", "50");

      if (reset) {
        const [pageData, idsData] = await Promise.all([
          apiFetch(`/api/songs?${pageParams.toString()}`),
          apiFetch(`/api/songs/ids?${filterParams.toString()}`),
        ]);
        state.songsTotal = pageData.total;
        state.songs = pageData.items;
        state.songs.forEach((s) => state.songCache.set(s.id, s));
        state.songsOffset = state.songs.length;
        state.currentFilterIds = new Set(idsData.ids || []);
      } else {
        const data = await apiFetch(`/api/songs?${pageParams.toString()}`);
        state.songsTotal = data.total;
        data.items.forEach((s) => state.songCache.set(s.id, s));
        state.songs = state.songs.concat(data.items);
        state.songsOffset = state.songs.length;
      }
      renderSongsList();
    } catch (err) {
      showToast(err.message);
    }
  }

  function updateSongsSelectionUI() {
    const totalSelected = state.selectedSongIds.size;
    const filterTotal = state.songsTotal;
    let matchedSelected = 0;
    state.currentFilterIds.forEach((id) => {
      if (state.selectedSongIds.has(id)) matchedSelected += 1;
    });

    const label =
      totalSelected > matchedSelected
        ? `${matchedSelected} / ${filterTotal} (${totalSelected} total)`
        : `${matchedSelected} / ${filterTotal} selected`;
    document.getElementById("songs-selected-count").textContent = label;

    const hasSelection = totalSelected > 0;
    document.getElementById("btn-clear-song-sel").disabled = !hasSelection;
    document.getElementById("btn-add-to-existing").disabled = !hasSelection;
    document.getElementById("btn-create-from-songs").disabled = !hasSelection;

    const selectAllChk = document.getElementById("songs-select-all");
    if (selectAllChk) {
      selectAllChk.checked = filterTotal > 0 && matchedSelected === filterTotal;
      selectAllChk.indeterminate = matchedSelected > 0 && matchedSelected < filterTotal;
    }
  }

  function renderSongsList() {
    updateSongsSelectionUI();
    document.getElementById("songs-total").textContent = `Showing ${state.songs.length} of ${state.songsTotal} songs`;

    const container = document.getElementById("songs-container");
    container.innerHTML = "";
    if (!state.songs.length) {
      const emptyMsg = state.showCheckedOnly ? "No checked songs." : "No matching songs found.";
      container.innerHTML = `<div class="card muted">${emptyMsg}</div>`;
    }
    state.songs.forEach((song) => {
      const row = document.createElement("div");
      row.className = "list-item";
      const chk = document.createElement("input");
      chk.type = "checkbox";
      chk.checked = state.selectedSongIds.has(song.id);
      chk.onchange = () => {
        if (chk.checked) state.selectedSongIds.add(song.id);
        else state.selectedSongIds.delete(song.id);
        updateSongsSelectionUI();
      };

      const main = document.createElement("div");
      main.className = "item-main";
      const titleEl = document.createElement("div");
      titleEl.className = "item-title";
      titleEl.textContent = song.title;
      const subEl = document.createElement("div");
      subEl.className = "item-sub";
      subEl.textContent = `${song.artist || "Unknown Artist"} • ${song.genre_name} • ${fmtDuration(song.duration)}`;
      main.appendChild(titleEl);
      main.appendChild(subEl);

      row.appendChild(chk);
      row.appendChild(main);
      container.appendChild(row);
    });

    const loadMoreBtn = document.getElementById("btn-load-more-songs");
    loadMoreBtn.classList.toggle("hidden", state.songs.length >= state.songsTotal);
    requestAnimationFrame(updateJumpControlsVisibility);
  }

  // ---------- Random Tab ----------
  function setupRandomTab() {
    document.getElementById("random-artist-search").addEventListener("input", renderRandomArtists);
    document.getElementById("btn-create-random").addEventListener("click", async () => {
      const prefix = document.getElementById("random-prefix").value;
      const count = Math.max(1, Math.min(200, Number(document.getElementById("random-count").value || 30)));
      try {
        const res = await apiFetch("/api/playlists/random", {
          method: "POST",
          body: JSON.stringify({
            prefix,
            genre_ids: Array.from(state.randomGenreIds),
            artists: Array.from(state.randomArtists),
            count,
          }),
        });
        showToast(`Created ${res.playlist.name}`);
        await loadPlaylists();
        document.querySelector('.tab-btn[data-tab="playlists"]').click();
        await openPlaylistDetail(res.playlist.id);
      } catch (err) {
        showToast(err.message);
      }
    });
  }

  function renderRandomGenres() {
    const el = document.getElementById("random-genres");
    el.innerHTML = "";
    state.genres.forEach((g) => {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = `chip ${state.randomGenreIds.has(g.id) ? "selected" : ""}`;
      chip.textContent = `${g.name} (${g.song_count})`;
      chip.onclick = () => {
        if (state.randomGenreIds.has(g.id)) state.randomGenreIds.delete(g.id);
        else state.randomGenreIds.add(g.id);
        renderRandomGenres();
      };
      el.appendChild(chip);
    });
  }

  function renderRandomArtists() {
    const q = document.getElementById("random-artist-search").value.trim().toLowerCase();
    const el = document.getElementById("random-artists");
    el.innerHTML = "";
    state.artists
      .filter((a) => !q || a.name.toLowerCase().includes(q))
      .slice(0, 80)
      .forEach((a) => {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = `chip ${state.randomArtists.has(a.name) ? "selected" : ""}`;
        chip.textContent = `${a.name} (${a.song_count})`;
        chip.onclick = () => {
          if (state.randomArtists.has(a.name)) state.randomArtists.delete(a.name);
          else state.randomArtists.add(a.name);
          renderRandomArtists();
        };
        el.appendChild(chip);
      });
  }

  function populateMetaDropdowns() {
    const genreSelect = document.getElementById("song-genre-filter");
    genreSelect.innerHTML = `<option value="">All Genres</option>`;
    state.genres.forEach((g) => {
      const opt = document.createElement("option");
      opt.value = String(g.id);
      opt.textContent = `${g.name} (${g.song_count})`;
      genreSelect.appendChild(opt);
    });

    const artistSelect = document.getElementById("song-artist-filter");
    artistSelect.innerHTML = `<option value="">All Artists</option>`;
    state.artists.forEach((a) => {
      const opt = document.createElement("option");
      opt.value = a.name;
      opt.textContent = `${a.name} (${a.song_count})`;
      artistSelect.appendChild(opt);
    });

    const prefixSelect = document.getElementById("random-prefix");
    prefixSelect.innerHTML = "";
    (state.me.allowed_prefixes || [state.me.user.key]).forEach((p) => {
      const opt = document.createElement("option");
      opt.value = p;
      opt.textContent = `${p} - ...`;
      prefixSelect.appendChild(opt);
    });
  }

  async function init() {
    setupTabs();
    setupJumpControls();
    setupPlaylistFilters();
    setupSongsTab();
    setupRandomTab();

    try {
      const [me, genres, artists] = await Promise.all([
        apiFetch("/api/me"),
        apiFetch("/api/genres"),
        apiFetch("/api/artists"),
      ]);
      state.me = me;
      state.genres = genres;
      state.artists = artists;
      document.getElementById("user-badge").textContent = `${me.user.name}${me.user.is_admin ? " (Admin)" : ""}`;
      const ownerFilterEl = document.getElementById("owner-filter");
      if (ownerFilterEl && !me.user.is_admin) {
        state.ownerFilter = me.user.key;
        ownerFilterEl.classList.add("hidden");
      }
      populateMetaDropdowns();
      renderRandomGenres();
      renderRandomArtists();
      await Promise.all([loadPlaylists(), loadSongs(true)]);
    } catch (err) {
      document.getElementById("user-badge").textContent = "Error";
      const container = document.getElementById("playlists-container");
      if (container) {
        container.innerHTML = `<div class="card muted">Failed to connect: ${err.message}</div>`;
      }
      showToast(err.message);
    }
  }

  init();
})();
