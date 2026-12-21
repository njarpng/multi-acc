require('dotenv').config();
const { Client, Options } = require('discord.js-selfbot-v13');
const { joinVoiceChannel } = require('@discordjs/voice');
const express = require('express');

// Cegah proses mati karena error tak tertangani (mis. library gagal mem-parse komponen pesan baru Discord)
process.on('uncaughtException', (err) => err && /valid MessageComponentType/.test(err.message) ? null : console.error('[uncaughtException]', err && err.message ? err.message : err));
process.on('unhandledRejection', (err) => console.error('[unhandledRejection]', err && err.message ? err.message : err));

// Web server kecil agar Railway tetap menjaga aplikasi tetap hidup
const app = express();
const PORT = process.env.PORT || 3000;
app.get('/', (req, res) => res.send('Service is running.'));
app.listen(PORT, () => console.log(`Keep-alive server aktif di port ${PORT}`));

// Ambil konfigurasi dari Environment Variables
const tokens = process.env.TOKENS ? process.env.TOKENS.split(',') : [];
const GUILD_ID = process.env.GUILD_IDS ? process.env.GUILD_IDS.split(',') : [];
const CHANNEL_ID = process.env.CHANNEL_IDS ? process.env.CHANNEL_IDS.split(',') : [];
const SELF_MUTE = process.env.SELF_MUTES ? process.env.SELF_MUTES.split(',') : [];  // default: true
const SELF_DEAF = process.env.SELF_DEAFS ? process.env.SELF_DEAFS.split(',') : []; // default: false
const TARGET_CHANNEL_ID = process.env.TARGET_CHANNEL_IDS ? process.env.TARGET_CHANNEL_IDS.split(',') : []; 
// ID Asli Jockie Music Bot (biasanya diawali 411916947773587456 atau varian premiumnya)
const JOCKIE_BOT_ID = process.env.JOCKIE_BOT_IDS ? process.env.JOCKIE_BOT_IDS.split(',') : [];
// Nomor akun (urutan di TOKENS, mulai dari 1) yang merespons Jockie. Default: akun #1
const RESPONDER_INDEXES = (process.env.RESPONDER_INDEXS ? process.env.RESPONDER_INDEXS.split(',') : [])
  .map((n) => parseInt(n.trim(), 10))
  .filter((n) => !Number.isNaN(n));
if (RESPONDER_INDEXES.length === 0) RESPONDER_INDEXES.push(1);

// Ambil nilai untuk akun ke-index; jika hanya satu nilai diisi, dipakai untuk semua akun
const pick = (list, index) => (list.length > 0 ? list[index] !== undefined ? list[index] : list[0] : undefined);
const toBool = (value, fallback) => (value === undefined || value === '' ? fallback : String(value).trim().toLowerCase() === 'true');

if (tokens.length === 0 || GUILD_ID.length === 0 || CHANNEL_ID.length === 0) {
  console.error('Error: Pastikan TOKENS, GUILD_ID, dan CHANNEL_ID sudah diisi di Environment Variables.');
  process.exit(1);
}

// Variabel penanda waktu untuk jeda 30 detik
const lastResponseTimes = {}; // cooldown per akun
const COOLDOWN_MS = 30000; // 30 detik dalam milidetik

// Fungsi untuk menjalankan satu klien akun
function startClient(token, index) {
  const client = new Client({
    checkUpdate: false,
    // Batasi cache agar memori tidak bocor (sebelumnya OOM berulang): script ini hanya butuh event pesan baru
    makeCache: Options.cacheWithLimits({
      ...Options.defaultMakeCacheSettings,
      MessageManager: 5,
      PresenceManager: 0,
      ReactionManager: 0,
      GuildMemberManager: 5,
      UserManager: 50,
      GuildBanManager: 0,
      GuildInviteManager: 0,
      GuildStickerManager: 0,
      GuildEmojiManager: 0,
      StageInstanceManager: 0,
      ThreadManager: 0,
      ThreadMemberManager: 0,
    }),
  });

  client.on('ready', async () => {
    console.log(`[Akun #${index + 1}] Login sebagai ${client.user.tag}`);

    try {
      const guildId = (pick(GUILD_ID, index) || '').trim();
      const channelId = (pick(CHANNEL_ID, index) || '').trim();
      const guild = await client.guilds.fetch(guildId);
      const channel = await guild.channels.fetch(channelId);

      if (!channel || !channel.isVoice()) {
        console.error(`[Akun #${index + 1}] Channel tidak ditemukan atau bukan voice channel.`);
        return;
      }

      joinVoiceChannel({
        channelId: channel.id,
        guildId: guild.id,
        group: client.user.id, // grup unik per akun agar koneksi tidak saling menimpa
        adapterCreator: guild.voiceAdapterCreator,
        selfDeaf: toBool(pick(SELF_DEAF, index), false), // Otomatis deafen
        selfMute: toBool(pick(SELF_MUTE, index), true), // Otomatis mute
      });

      console.log(`[Akun #${index + 1}] Berhasil masuk ke voice channel: ${channel.name}`);
    } catch (error) {
      console.error(`[Akun #${index + 1}] Gagal bergabung ke voice:`, error.message);
    }
  });

  // Pakai paket mentah ('raw') karena library gagal mem-parse pesan dengan komponen baru Discord
  // (error "data.type is not a valid MessageComponentType") sehingga 'messageCreate' tidak pernah terpicu untuk pesan itu.
  const collectText = (node, out) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) return node.forEach((n) => collectText(n, out));
    if (typeof node.content === 'string') out.push(node.content);
    if (typeof node.title === 'string') out.push(node.title);
    if (typeof node.description === 'string') out.push(node.description);
    if (typeof node.label === 'string') out.push(node.label);
    collectText(node.components, out);
    collectText(node.embeds, out);
  };

  client.on('raw', (packet) => {
    if (!packet || packet.t !== 'MESSAGE_CREATE' || !packet.d) return;
    const data = packet.d;

    // 0. Hanya satu akun yang boleh merespons
    if (!RESPONDER_INDEXES.includes(index + 1)) return;

    // 1. Hanya channel target milik akun ini
    const myTarget = (pick(TARGET_CHANNEL_ID, index) || '').trim();
    if (!myTarget || data.channel_id !== myTarget) return;

    // 2. Pengirim harus bot Jockie Music
    if (!data.author || !JOCKIE_BOT_ID.map((v) => v.trim()).includes(data.author.id)) return;

    // 3-4. Cari teks pemicu di konten, embed, maupun komponen
    const texts = [];
    collectText(data.content, texts);
    if (typeof data.content === 'string') texts.push(data.content);
    collectText(data.embeds, texts);
    collectText(data.components, texts);
    const all = texts.join('\n').toLowerCase();
    const hasTriggerText = all.includes('hey wake up!') || all.includes('are you still here?');
    if (!hasTriggerText) return;

    const currentTime = Date.now();
    if (currentTime - (lastResponseTimes[index] || 0) >= COOLDOWN_MS) {
      lastResponseTimes[index] = currentTime; // cegah balasan ganda saat jeda acak berjalan
      setTimeout(async () => {
        try {
          const channel = await client.channels.fetch(data.channel_id);
          await channel.send('yes');
          console.log(`[${new Date().toLocaleTimeString()}] [Akun #${index + 1}] Berhasil merespons Jockie Music di: ${channel.name}.`);
        } catch (error) {
          lastResponseTimes[index] = 0;
          console.error(`[Akun #${index + 1}] Gagal mengirim pesan:`, error.message);
        }
      }, Math.floor(Math.random() * 2000) + 1000);
    } else {
      const timeLeft = Math.ceil((COOLDOWN_MS - (currentTime - (lastResponseTimes[index] || 0))) / 1000);
      console.log(`Trigger terdeteksi, tetapi dilewati karena cooldown tersisa ${timeLeft} detik.`);
    }
  });

  client.login(token.trim()).catch((err) => {
    console.error(`[Akun #${index + 1}] Gagal login (Token tidak valid atau diblokir):`, err.message);
  });
}

// Jalankan semua token secara bertahap dengan jeda untuk menghindari rate-limit
tokens.forEach((token, index) => {
  setTimeout(() => {
    startClient(token, index);
  }, index * 5000); // Jeda 5 detik antar akun
});
