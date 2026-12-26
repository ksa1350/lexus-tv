// Shared real-time sync (ntfy.sh WSS + text/plain POST) & YouTube utilities
(function (global) {
  'use strict';

  var TOPIC_PREFIX = 'lexus_yt_car_v1_';
  var PIPED_INSTANCES = [
    'https://api.piped.private.coffee',
    'https://pipedapi.adminforge.de',
    'https://pipedapi.leptons.xyz',
    'https://pipedapi.kavin.rocks'
  ];

  function generateRoomCode() {
    var code = '';
    for (var i = 0; i < 6; i++) {
      code += String(Math.floor(Math.random() * 10));
    }
    return code;
  }

  function normalizeRoomCode(raw) {
    return String(raw || '').replace(/[^0-9a-zA-Z]/g, '').toUpperCase().slice(0, 10);
  }

  function formatRoomCode(code) {
    var clean = normalizeRoomCode(code);
    if (clean.length === 6) {
      return clean.slice(0, 3) + ' ' + clean.slice(3);
    }
    return clean;
  }

  function formatTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) return '0:00';
    var total = Math.floor(sec);
    var h = Math.floor(total / 3600);
    var m = Math.floor((total % 3600) / 60);
    var s = total % 60;
    var ss = s < 10 ? '0' + s : String(s);
    if (h > 0) {
      var mm = m < 10 ? '0' + m : String(m);
      return h + ':' + mm + ':' + ss;
    }
    return m + ':' + ss;
  }

  function parseYouTubeInput(raw) {
    var str = String(raw || '').trim();
    if (!str) return null;

    // Raw 11-char video ID
    if (/^[a-zA-Z0-9_-]{11}$/.test(str)) {
      return { videoId: str, listId: null };
    }

    var candidate = str;
    // Extract first URL if user pasted share text like "Title https://youtu.be/xxxx"
    var urlMatch = str.match(/https?:\/\/[^\s]+/i);
    if (urlMatch) {
      candidate = urlMatch[0];
    } else if (/^(www\.|m\.|music\.)?(youtube\.com|youtu\.be)\//i.test(str)) {
      candidate = 'https://' + str;
    } else {
      return null;
    }

    try {
      var u = new URL(candidate);
      var host = u.hostname.replace(/^www\./i, '').toLowerCase();
      var listId = u.searchParams.get('list');
      var videoId = null;

      if (host === 'youtu.be') {
        videoId = u.pathname.replace(/^\/+/, '').split('/')[0];
      } else if (host.endsWith('youtube.com') || host.endsWith('youtube-nocookie.com')) {
        if (u.searchParams.get('v')) {
          videoId = u.searchParams.get('v');
        } else {
          var parts = u.pathname.split('/').filter(Boolean);
          if (parts.length >= 2 && (parts[0] === 'shorts' || parts[0] === 'embed' || parts[0] === 'live' || parts[0] === 'v')) {
            videoId = parts[1];
          }
        }
      }

      if (videoId && !/^[a-zA-Z0-9_-]{11}$/.test(videoId)) {
        videoId = null;
      }

      if (videoId || listId) {
        return { videoId: videoId, listId: listId };
      }
    } catch (e) {
      return null;
    }
    return null;
  }

  function videoThumbnail(videoId) {
    return 'https://i.ytimg.com/vi/' + encodeURIComponent(videoId) + '/hqdefault.jpg';
  }

  async function fetchVideoMeta(videoId) {
    var fallback = {
      videoId: videoId,
      title: 'فيديو يوتيوب',
      channel: 'YouTube',
      duration: 0,
      thumbnail: videoThumbnail(videoId)
    };
    try {
      var res = await fetch('https://noembed.com/embed?url=' + encodeURIComponent('https://www.youtube.com/watch?v=' + videoId));
      if (!res.ok) return fallback;
      var data = await res.json();
      return {
        videoId: videoId,
        title: data.title || fallback.title,
        channel: data.author_name || fallback.channel,
        duration: 0,
        thumbnail: data.thumbnail_url || fallback.thumbnail
      };
    } catch (e) {
      return fallback;
    }
  }

  async function searchYouTube(query) {
    var q = String(query || '').trim();
    if (!q) return [];
    var lastError = null;

    for (var i = 0; i < PIPED_INSTANCES.length; i++) {
      var base = PIPED_INSTANCES[i];
      var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      var timer = setTimeout(function () {
        if (controller) controller.abort();
      }, 6500);

      try {
        var url = base + '/search?q=' + encodeURIComponent(q) + '&filter=videos';
        var res = await fetch(url, controller ? { signal: controller.signal } : undefined);
        clearTimeout(timer);
        if (!res.ok) continue;
        var data = await res.json();
        var items = Array.isArray(data.items) ? data.items : [];
        var mapped = [];
        for (var j = 0; j < items.length; j++) {
          var it = items[j];
          if (!it || (it.type && it.type !== 'stream')) continue;
          var parsed = parseYouTubeInput('https://youtube.com' + (it.url || ''));
          if (!parsed || !parsed.videoId) continue;
          mapped.push({
            videoId: parsed.videoId,
            title: it.title || 'فيديو يوتيوب',
            channel: it.uploaderName || 'YouTube',
            duration: typeof it.duration === 'number' && it.duration > 0 ? it.duration : 0,
            thumbnail: videoThumbnail(parsed.videoId)
          });
        }
        if (mapped.length > 0) return mapped;
      } catch (err) {
        clearTimeout(timer);
        lastError = err;
      }
    }
    throw lastError || new Error('SEARCH_UNAVAILABLE');
  }

  function createSyncChannel(options) {
    var room = normalizeRoomCode(options.room);
    var role = options.role || 'tv';
    var onMessage = options.onMessage || function () {};
    var onStatus = options.onStatus || function () {};

    var clientId = role + '_' + Math.random().toString(36).slice(2, 10);
    var topic = TOPIC_PREFIX + room;
    var ws = null;
    var closed = false;
    var retryMs = 1000;
    var retryTimer = null;
    var seenIds = [];
    var seenSet = {};
    var everConnected = false;

    function rememberId(id) {
      if (!id) return false;
      if (seenSet[id]) return true;
      seenSet[id] = true;
      seenIds.push(id);
      if (seenIds.length > 250) {
        var old = seenIds.shift();
        delete seenSet[old];
      }
      return false;
    }

    function connect() {
      if (closed || !room) return;
      onStatus('connecting');
      var wsUrl = 'wss://ntfy.sh/' + encodeURIComponent(topic) + '/ws' + (everConnected ? '?since=8s' : '');
      try {
        ws = new WebSocket(wsUrl);
      } catch (e) {
        scheduleReconnect();
        return;
      }

      ws.onopen = function () {
        retryMs = 1000;
        everConnected = true;
        onStatus('open');
      };

      ws.onmessage = function (ev) {
        try {
          var wrapper = JSON.parse(ev.data);
          if (!wrapper || wrapper.event !== 'message' || !wrapper.message) return;
          var payload = JSON.parse(wrapper.message);
          if (!payload || payload.sender === clientId) return;
          if (payload.id && rememberId(payload.id)) return;
          onMessage(payload);
        } catch (e) {
          // Ignore non-JSON or keepalive frames
        }
      };

      ws.onerror = function () {
        onStatus('error');
      };

      ws.onclose = function () {
        if (!closed) {
          onStatus('reconnecting');
          scheduleReconnect();
        }
      };
    }

    function scheduleReconnect() {
      if (closed || retryTimer) return;
      retryTimer = setTimeout(function () {
        retryTimer = null;
        retryMs = Math.min(retryMs * 1.6, 6000);
        connect();
      }, retryMs);
    }

    function send(type, data) {
      if (!room) return Promise.resolve(false);
      var msg = {
        id: clientId + '_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
        sender: clientId,
        role: role,
        type: type,
        data: data || {},
        ts: Date.now()
      };
      rememberId(msg.id);
      return fetch('https://ntfy.sh/' + encodeURIComponent(topic), {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: JSON.stringify(msg)
      }).then(function (r) {
        return r.ok;
      }).catch(function () {
        return false;
      });
    }

    function destroy() {
      closed = true;
      if (retryTimer) clearTimeout(retryTimer);
      if (ws) {
        try { ws.close(); } catch (e) {}
      }
    }

    connect();

    return {
      room: room,
      clientId: clientId,
      send: send,
      destroy: destroy
    };
  }

  global.LexusSync = {
    generateRoomCode: generateRoomCode,
    normalizeRoomCode: normalizeRoomCode,
    formatRoomCode: formatRoomCode,
    formatTime: formatTime,
    parseYouTubeInput: parseYouTubeInput,
    videoThumbnail: videoThumbnail,
    fetchVideoMeta: fetchVideoMeta,
    searchYouTube: searchYouTube,
    createSyncChannel: createSyncChannel
  };
})(window);
