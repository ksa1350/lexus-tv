// Shared real-time sync (MQTT 3.1.1 over WSS) & fast YouTube utilities
(function (global) {
  'use strict';

  var MQTT_BROKERS = [
    'wss://broker.emqx.io:8084/mqtt',
    'wss://broker.hivemq.com:8884/mqtt'
  ];
  var TOPIC_PREFIX = 'lexustv/v2/';
  var PIPED_INSTANCES = [
    'https://api.piped.private.coffee',
    'https://pipedapi.adminforge.de',
    'https://pipedapi.leptons.xyz',
    'https://pipedapi.kavin.rocks'
  ];

  var textEncoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;
  var textDecoder = typeof TextDecoder !== 'undefined' ? new TextDecoder() : null;

  function utf8Encode(str) {
    if (textEncoder) return textEncoder.encode(str);
    var encoded = unescape(encodeURIComponent(str));
    var out = new Uint8Array(encoded.length);
    for (var i = 0; i < encoded.length; i++) out[i] = encoded.charCodeAt(i);
    return out;
  }

  function utf8Decode(bytes) {
    if (textDecoder) return textDecoder.decode(bytes);
    var bin = '';
    for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return decodeURIComponent(escape(bin));
  }

  function concatBytes(parts) {
    var total = 0;
    for (var i = 0; i < parts.length; i++) total += parts[i].length;
    var out = new Uint8Array(total);
    var offset = 0;
    for (var j = 0; j < parts.length; j++) {
      out.set(parts[j], offset);
      offset += parts[j].length;
    }
    return out;
  }

  function mqttStr(str) {
    var b = utf8Encode(str);
    var hdr = new Uint8Array([(b.length >> 8) & 0xff, b.length & 0xff]);
    return concatBytes([hdr, b]);
  }

  function mqttRemLen(len) {
    var arr = [];
    do {
      var d = len % 128;
      len = Math.floor(len / 128);
      if (len > 0) d |= 0x80;
      arr.push(d);
    } while (len > 0);
    return new Uint8Array(arr);
  }

  function buildConnectPacket(clientId) {
    var vh = concatBytes([
      mqttStr('MQTT'),
      new Uint8Array([0x04, 0x02, 0x00, 0x14]) // MQTT 3.1.1, cleanSession=1, keepalive=20s
    ]);
    var pl = mqttStr(clientId);
    return concatBytes([new Uint8Array([0x10]), mqttRemLen(vh.length + pl.length), vh, pl]);
  }

  function buildSubscribePacket(packetId, topic) {
    var body = concatBytes([
      new Uint8Array([(packetId >> 8) & 0xff, packetId & 0xff]),
      mqttStr(topic),
      new Uint8Array([0x00])
    ]);
    return concatBytes([new Uint8Array([0x82]), mqttRemLen(body.length), body]);
  }

  function buildPublishPacket(topic, messageStr) {
    var t = mqttStr(topic);
    var m = utf8Encode(messageStr);
    return concatBytes([new Uint8Array([0x30]), mqttRemLen(t.length + m.length), t, m]);
  }

  function buildPingPacket() {
    return new Uint8Array([0xc0, 0x00]);
  }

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

    if (/^[a-zA-Z0-9_-]{11}$/.test(str)) {
      return { videoId: str, listId: null };
    }

    var candidate = str;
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

  function compactItem(item) {
    if (!item || !item.videoId) return null;
    return {
      videoId: String(item.videoId),
      title: String(item.title || 'فيديو يوتيوب').slice(0, 120),
      channel: String(item.channel || 'YouTube').slice(0, 60),
      duration: Number(item.duration) || 0
    };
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
        thumbnail: videoThumbnail(videoId)
      };
    } catch (e) {
      return fallback;
    }
  }

  function fetchFromPipedInstance(base, q) {
    var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = setTimeout(function () {
      if (controller) controller.abort();
    }, 5000);

    var url = base + '/search?q=' + encodeURIComponent(q) + '&filter=videos';
    return fetch(url, controller ? { signal: controller.signal } : undefined)
      .then(function (res) {
        clearTimeout(timer);
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then(function (data) {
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
        if (mapped.length === 0) throw new Error('EMPTY');
        return mapped;
      })
      .catch(function (err) {
        clearTimeout(timer);
        throw err;
      });
  }

  // Race all Piped instances in parallel for fastest response
  function searchYouTube(query) {
    var q = String(query || '').trim();
    if (!q) return Promise.resolve([]);

    return new Promise(function (resolve, reject) {
      var settled = false;
      var failed = 0;
      var total = PIPED_INSTANCES.length;

      for (var i = 0; i < total; i++) {
        fetchFromPipedInstance(PIPED_INSTANCES[i], q).then(
          function (results) {
            if (!settled) {
              settled = true;
              resolve(results);
            }
          },
          function (err) {
            failed++;
            if (!settled && failed >= total) {
              settled = true;
              reject(err || new Error('SEARCH_UNAVAILABLE'));
            }
          }
        );
      }
    });
  }

  function createSyncChannel(options) {
    var room = normalizeRoomCode(options.room);
    var role = options.role || 'tv';
    var onMessage = options.onMessage || function () {};
    var onStatus = options.onStatus || function () {};

    var clientId = 'lxtv_' + role + '_' + Math.random().toString(36).slice(2, 10);
    var topic = TOPIC_PREFIX + room;
    var brokerIdx = 0;
    var ws = null;
    var closed = false;
    var ready = false;
    var retryMs = 400;
    var retryTimer = null;
    var pingTimer = null;
    var outbox = [];
    var seenIds = [];
    var seenSet = {};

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

    function stopTimers() {
      if (pingTimer) {
        clearInterval(pingTimer);
        pingTimer = null;
      }
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
    }

    function flushOutbox() {
      if (!ready || !ws || ws.readyState !== 1) return;
      while (outbox.length > 0) {
        var jsonStr = outbox.shift();
        try {
          ws.send(buildPublishPacket(topic, jsonStr));
        } catch (e) {
          outbox.unshift(jsonStr);
          break;
        }
      }
    }

    function handleIncomingBytes(buf) {
      var offset = 0;
      while (offset + 2 <= buf.length) {
        var first = buf[offset];
        var pktType = first >> 4;
        var flags = first & 0x0f;
        var pos = offset + 1;
        var remLen = 0;
        var mult = 1;
        var byteVal = 0;
        var validLen = false;

        while (pos < buf.length) {
          byteVal = buf[pos++];
          remLen += (byteVal & 0x7f) * mult;
          if ((byteVal & 0x80) === 0) {
            validLen = true;
            break;
          }
          mult *= 128;
          if (mult > 2097152) break;
        }

        if (!validLen || pos + remLen > buf.length) break;

        var end = pos + remLen;

        if (pktType === 2) {
          if (buf[pos + 1] === 0 && ws && ws.readyState === 1) {
            ws.send(buildSubscribePacket(1, topic));
          }
        } else if (pktType === 9) {
          ready = true;
          retryMs = 400;
          onStatus('open');
          flushOutbox();
        } else if (pktType === 3) {
          var tLen = (buf[pos] << 8) | buf[pos + 1];
          var qos = (flags >> 1) & 0x03;
          var pStart = pos + 2 + tLen + (qos > 0 ? 2 : 0);
          if (pStart <= end) {
            var payloadStr = utf8Decode(buf.subarray(pStart, end));
            try {
              var payload = JSON.parse(payloadStr);
              if (payload && payload.sender !== clientId) {
                if (!payload.id || !rememberId(payload.id)) {
                  onMessage(payload);
                }
              }
            } catch (e) {}
          }
        }

        offset = end;
      }
    }

    function connect() {
      if (closed || !room) return;
      stopTimers();
      ready = false;
      onStatus('connecting');

      var brokerUrl = MQTT_BROKERS[brokerIdx % MQTT_BROKERS.length];
      try {
        ws = new WebSocket(brokerUrl, ['mqtt']);
        ws.binaryType = 'arraybuffer';
      } catch (e) {
        scheduleReconnect(true);
        return;
      }

      var socketRef = ws;

      socketRef.onopen = function () {
        if (closed || socketRef !== ws) return;
        try {
          socketRef.send(buildConnectPacket(clientId));
          pingTimer = setInterval(function () {
            if (ws && ws.readyState === 1) {
              try { ws.send(buildPingPacket()); } catch (e) {}
            }
          }, 15000);
        } catch (e) {
          scheduleReconnect(true);
        }
      };

      socketRef.onmessage = function (ev) {
        if (closed || socketRef !== ws) return;
        if (ev.data && typeof ev.data.byteLength === 'number') {
          var bytes = ArrayBuffer.isView(ev.data)
            ? new Uint8Array(ev.data.buffer, ev.data.byteOffset, ev.data.byteLength)
            : new Uint8Array(ev.data);
          handleIncomingBytes(bytes);
        } else if (ev.data && typeof ev.data.arrayBuffer === 'function') {
          ev.data.arrayBuffer().then(function (ab) {
            if (!closed && socketRef === ws) handleIncomingBytes(new Uint8Array(ab));
          });
        }
      };

      socketRef.onerror = function () {
        if (closed || socketRef !== ws) return;
        onStatus('error');
      };

      socketRef.onclose = function () {
        if (closed || socketRef !== ws) return;
        var wasReady = ready;
        ready = false;
        stopTimers();
        onStatus('reconnecting');
        scheduleReconnect(!wasReady);
      };
    }

    function scheduleReconnect(switchBroker) {
      if (closed || retryTimer) return;
      if (switchBroker) brokerIdx = (brokerIdx + 1) % MQTT_BROKERS.length;
      retryTimer = setTimeout(function () {
        retryTimer = null;
        retryMs = Math.min(retryMs * 1.5, 4000);
        connect();
      }, retryMs);
    }

    function onVisibilityOrOnline() {
      if (closed) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (!ws || ws.readyState === 2 || ws.readyState === 3) {
        retryMs = 300;
        connect();
      }
    }

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityOrOnline);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('online', onVisibilityOrOnline);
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
      var serialized = JSON.stringify(msg);

      if (ready && ws && ws.readyState === 1) {
        try {
          ws.send(buildPublishPacket(topic, serialized));
          return Promise.resolve(true);
        } catch (e) {}
      }

      outbox.push(serialized);
      if (outbox.length > 20) outbox.shift();
      if (!ws || ws.readyState > 1) {
        connect();
      }
      return Promise.resolve(true);
    }

    function destroy() {
      closed = true;
      ready = false;
      stopTimers();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityOrOnline);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', onVisibilityOrOnline);
      }
      if (ws) {
        try { ws.close(); } catch (e) {}
        ws = null;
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
    compactItem: compactItem,
    fetchVideoMeta: fetchVideoMeta,
    searchYouTube: searchYouTube,
    createSyncChannel: createSyncChannel
  };
})(window);
