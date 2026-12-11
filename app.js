/* ============================================================================
 * app.js — CBT TKA SDN 1 GERDUREN 2026 (Irisan D-1 + D-2)
 * Vanilla JS, tanpa build step, tanpa CDN. Data lewat SATU fungsi RPC
 * `api` di Supabase (POST /rest/v1/rpc/api) untuk semua operasi yang butuh
 * otorisasi/kunci jawaban, DITAMBAH akses tabel langsung anon yang diizinkan
 * 02-rls.sql pada irisan D-2 (baca subjects/questions/question_options aktif).
 * Simpan jawaban/waktu DULU lewat upsert REST, kini lewat RPC save_answer /
 * save_waktu_soal (upsert REST tidak pernah jalan live: butuh policy SELECT
 * yang sengaja tidak ada pada tabel jawaban). Anon TIDAK PERNAH membaca
 * answer_keys, exam_sessions, answers, results, participants, atau exams
 * secara langsung — pemulihan jawaban HANYA lewat RPC recover_session.
 *
 * Aksi RPC yang dipakai (lihat deployment/sql/04_rpc.sql):
 *   D-1: portal_status, admin_login, me
 *   D-2: confirm_participant, participant_login, start_exam,
 *        recover_session, submit_exam, log_violation, hasil_saya,
 *        save_answer, save_waktu_soal, portal_status (cek koneksi)
 *
 * Sesi admin disimpan di sessionStorage (hilang saat tab ditutup).
 * Identitas sesi PESERTA disimpan di localStorage (hanya nomor peserta +
 * token ujian + id sesi + cuplikan konfigurasi ujian) — jawaban TIDAK
 * PERNAH disimpan di localStorage; jawaban hanya di Supabase.
 * ========================================================================== */
(function () {
  'use strict';

  /* ------------------------------ Konfigurasi ------------------------------ */
  var KONFIG = window.CBT_CONFIG || {};
  var KUNCI_SESI = 'cbt-tka.sesi.v1';

  function konfigurasiSiap() {
    var url = KONFIG.SUPABASE_URL || '';
    var kunci = KONFIG.SUPABASE_ANON_KEY || '';
    if (!url || !kunci) return false;
    if (url.indexOf('http') !== 0) return false;
    if (url.indexOf('PROYEK-ANDA') !== -1) return false;
    if (kunci.indexOf('ISI_ANON_KEY') !== -1) return false;
    return true;
  }

  /* ------------------------------ Util ------------------------------ */
  function $(id) { return document.getElementById(id); }

  function teks(el, nilai) {
    if (el) el.textContent = nilai == null ? '' : String(nilai);
  }

  var pewaktuToast = null;
  function tampilToast(pesan) {
    var el = $('toast');
    if (!el) return;
    el.textContent = pesan;
    el.classList.add('tampil');
    if (pewaktuToast) clearTimeout(pewaktuToast);
    pewaktuToast = setTimeout(function () { el.classList.remove('tampil'); }, 3500);
  }

  /* ------------------------------ Sesi admin ------------------------------ */
  function sesiMuat() {
    try {
      var mentah = sessionStorage.getItem(KUNCI_SESI);
      return mentah ? JSON.parse(mentah) : null;
    } catch (e) {
      return null;
    }
  }

  function sesiSimpan(sesi) {
    try { sessionStorage.setItem(KUNCI_SESI, JSON.stringify(sesi)); } catch (e) { /* abaikan */ }
  }

  function sesiHapus() {
    try { sessionStorage.removeItem(KUNCI_SESI); } catch (e) { /* abaikan */ }
  }

  function tokenSesi() {
    var sesi = sesiMuat();
    return sesi && sesi.token ? sesi.token : null;
  }

  /* ------------------------------ Klien RPC ------------------------------ */
  /* Jalur RPC ke Supabase. Satu-satunya jalur untuk operasi yang butuh
     otorisasi atau kunci jawaban. Akses tabel langsung (D-2) hanya untuk
     baca soal aktif (restGet di bawah) — tulis jawaban/waktu DULU lewat
     restUpsert, kini lewat RPC save_answer / save_waktu_soal karena
     upsert REST tidak pernah jalan live (butuh policy SELECT yang sengaja
     tidak ada pada tabel jawaban). */
  function panggilApi(aksi, payload, token) {
    var url = String(KONFIG.SUPABASE_URL || '').replace(/\/$/, '') + '/rest/v1/rpc/api';
    return fetch(url, {
      method: 'POST',
      headers: {
        'apikey': KONFIG.SUPABASE_ANON_KEY,
        'Authorization': 'Bearer ' + KONFIG.SUPABASE_ANON_KEY,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        p_action: aksi,
        p_payload: payload || {},
        p_token: token || null
      })
    }).then(function (res) {
      if (!res.ok) {
        var galat = new Error('HTTP ' + res.status);
        galat.code = 'HTTP_' + res.status;
        throw galat;
      }
      return res.json();
    }).then(function (data) {
      if (!data || data.ok !== true) {
        var galat = new Error((data && data.error && data.error.pesan) || 'Terjadi kesalahan.');
        galat.code = (data && data.error && data.error.code) || 'KESALAHAN_TIDAK_DIKENAL';
        throw galat;
      }
      return data;
    }).catch(function (err) {
      if (err && err.code) throw err;
      var galat = new Error('Tidak dapat terhubung ke server.');
      galat.code = 'JARINGAN';
      throw galat;
    });
  }

  /* ------------------------------ Tampilan ------------------------------ */
  var TAMPILAN = ['tampilan-portal', 'tampilan-masuk-admin', 'tampilan-admin',
    'tampilan-identitas', 'tampilan-konfirmasi', 'tampilan-ujian', 'tampilan-selesai'];

  function tampilkan(idTampilan) {
    TAMPILAN.forEach(function (id) {
      var el = $(id);
      if (el) el.hidden = (id !== idTampilan);
    });
    var utama = $('konten-utama');
    if (utama) utama.focus();
  }

  function aturStatusServer(teksStatus, kelas) {
    var el = $('status-server');
    if (!el) return;
    el.textContent = teksStatus;
    el.className = 'status-server' + (kelas ? ' ' + kelas : '');
  }

  function formatTanggal(isoTanggal) {
    if (!isoTanggal) return '';
    /* Tanggal 'YYYY-MM-DD' diparse per komponen supaya tidak bergeser
       satu hari oleh zona waktu perangkat (new Date('YYYY-MM-DD')
       dibaca sebagai tengah malam UTC). */
    var cocok = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(isoTanggal));
    if (cocok) {
      var namaBulan = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
        'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
      var bulan = parseInt(cocok[2], 10);
      if (bulan >= 1 && bulan <= 12) {
        return parseInt(cocok[3], 10) + ' ' + namaBulan[bulan - 1] + ' ' + cocok[1];
      }
    }
    var d = new Date(isoTanggal);
    if (isNaN(d.getTime())) return String(isoTanggal);
    try {
      return d.toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' });
    } catch (e) {
      return String(isoTanggal);
    }
  }

  function formatJam(isoWaktu) {
    if (!isoWaktu) return '';
    var d = new Date(isoWaktu);
    if (isNaN(d.getTime())) return String(isoWaktu);
    try {
      return d.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
    } catch (e) {
      return String(isoWaktu);
    }
  }

  /* Mode latihan (di rumah, 11 Des 2026): ujian latihan boleh aktif
     bersamaan dengan ujian lain, tanpa peringatan pelanggaran dan tanpa
     layar penuh paksa. Token ujian yang menentukan peserta masuk ke
     ujian yang mana. */
  function ujianLatihan(exam) { return !!(exam && exam.mode_latihan); }
  function durasiTampil(exam) {
    if (ujianLatihan(exam)) return 'Tanpa batas waktu';
    return exam && exam.durasi_menit != null ? exam.durasi_menit + ' menit' : '—';
  }
  function jumlahSoalTampil(exam, cadangan) {
    if (exam && exam.jumlah_soal) return exam.jumlah_soal;
    if (exam && exam.jumlah_soal_tersedia != null) return exam.jumlah_soal_tersedia;
    return cadangan != null ? cadangan : '—';
  }
  function daftarUjianAktif(data) {
    if (data && data.ujianAktifList && data.ujianAktifList.length) {
      return data.ujianAktifList;
    }
    return data && data.ujianAktif ? [data.ujianAktif] : [];
  }

  /* ------------------------------ Portal ------------------------------ */
  /* Render keadaan portal dari jawaban portal_status. Dipisah dari fetch
     supaya alurnya bisa diuji tanpa jaringan (tiga keadaan + gagal). */
  function renderPortal(data) {
    var namaSekolah = (data && data.namaSekolah) || 'SD Negeri 1 Gerduren';
    teks($('nama-sekolah-header'), namaSekolah);
    teks($('nama-sekolah-portal'), namaSekolah);

    var kartu = $('kartu-ujian');
    var tombol = $('tombol-mulai');
    var pesan = $('portal-pesan');
    var pesanMulai = $('pesan-mulai');
    if (pesanMulai) pesanMulai.hidden = true;

    if (!data || !data.serverSiap) {
      aturStatusServer('Server belum dikonfigurasi', 'status-amber');
      if (pesan) pesan.textContent = 'Server belum dikonfigurasi administrator — hubungi administrator.';
      if (kartu) {
        kartu.innerHTML = '';
        var p = document.createElement('p');
        p.className = 'teks-redup';
        p.textContent = 'Server belum dikonfigurasi administrator — hubungi administrator.';
        kartu.appendChild(p);
      }
      if (tombol) tombol.disabled = true; tombol.hidden = false;
      return;
    }

    aturStatusServer('Server siap', 'status-hijau');

    var daftarAktif = daftarUjianAktif(data);
    if (!daftarAktif.length) {
      if (pesan) pesan.textContent = 'Belum ada ujian yang diaktifkan administrator.';
      if (kartu) {
        kartu.innerHTML = '';
        var p2 = document.createElement('p');
        p2.className = 'teks-redup';
        p2.textContent = 'Belum ada ujian yang diaktifkan administrator.';
        kartu.appendChild(p2);
      }
      if (tombol) tombol.disabled = true; tombol.hidden = false;
      return;
    }

    /* Ada ujian aktif (latihan boleh lebih dari satu bersamaan). Siswa
       memilih mata pelajaran lewat tombol pada kartunya; latihan tidak
       perlu token, ujian resmi tetap memakai token. */
    var semuaLatihan = daftarAktif.every(function (e) { return ujianLatihan(e); });
    if (pesan) {
      pesan.textContent = semuaLatihan
        ? 'Pilih mata pelajaran yang mau dilatih, lalu isi nama dan nomor peserta. Tidak perlu token.'
        : 'Ada ujian aktif. Periksa detailnya, lalu tekan tombol mulai pada kartunya.';
    }
    if (kartu) {
      kartu.innerHTML = '';
      daftarAktif.forEach(function (ujian) {
        var dl = document.createElement('dl');
        dl.className = 'daftar-ujian';
        var baris = [
          ['Ujian', ujian.nama || '—'],
          ['Mata pelajaran', ujian.nama_mapel || '—'],
          ['Durasi', durasiTampil(ujian)],
          ['Jumlah soal', jumlahSoalTampil(ujian, data.jumlahSoal)],
          ['Tanggal', ujianLatihan(ujian) ? 'Kapan saja' : (formatTanggal(ujian.tanggal) || '—')],
          ['Waktu', ujianLatihan(ujian) ? 'Kapan saja'
            : ((formatJam(ujian.waktu_mulai) && formatJam(ujian.waktu_selesai))
              ? formatJam(ujian.waktu_mulai) + ' – ' + formatJam(ujian.waktu_selesai) : '—')]
        ];
        baris.forEach(function (pasangan) {
          var dt = document.createElement('dt');
          dt.textContent = pasangan[0];
          var dd = document.createElement('dd');
          dd.textContent = String(pasangan[1]);
          dl.appendChild(dt);
          dl.appendChild(dd);
        });
        kartu.appendChild(dl);
        var tombolPilih = document.createElement('button');
        tombolPilih.type = 'button';
        tombolPilih.className = 'tombol-utama tombol-penuh tombol-pilih-ujian';
        tombolPilih.textContent = ujianLatihan(ujian)
          ? 'Mulai Latihan ' + (ujian.nama_mapel || '')
          : 'MULAI UJIAN';
        tombolPilih.addEventListener('click', function () { bukaIdentitas(ujian); });
        kartu.appendChild(tombolPilih);
      });
    }
    if (tombol) { tombol.disabled = true; tombol.hidden = true; }

    /* Tautan langsung dari website sekolah: ?mapel=BIN|MTK membuka
       formulir identitas latihan mata pelajaran itu. */
    if (!tautanMapelDiproses) {
      tautanMapelDiproses = true;
      try {
        var kodeMapel = new URLSearchParams(window.location.search).get('mapel');
        if (kodeMapel) {
          var cocok = daftarAktif.filter(function (e) {
            return ujianLatihan(e) &&
              String(e.kode_mapel || '').toUpperCase() === kodeMapel.toUpperCase();
          })[0];
          if (cocok) bukaIdentitas(cocok);
        }
      } catch (e) { /* abaikan */ }
    }
  }

  function renderPortalGagal() {
    teks($('nama-sekolah-header'), 'SD Negeri 1 Gerduren');
    teks($('nama-sekolah-portal'), 'SD Negeri 1 Gerduren');
    aturStatusServer('Tidak dapat terhubung ke server', 'status-merah');
    var pesan = $('portal-pesan');
    if (pesan) pesan.textContent = 'Tidak dapat terhubung ke server. Periksa koneksi internet Anda dan coba lagi.';
    var kartu = $('kartu-ujian');
    if (kartu) {
      kartu.innerHTML = '';
      var p = document.createElement('p');
      p.className = 'teks-redup';
      p.textContent = 'Tidak dapat terhubung ke server.';
      kartu.appendChild(p);
    }
    var tombol = $('tombol-mulai');
    if (tombol) tombol.disabled = true; tombol.hidden = false;
    var pesanMulai = $('pesan-mulai');
    if (pesanMulai) pesanMulai.hidden = true;
  }

  function muatPortal() {
    if (!konfigurasiSiap()) {
      renderPortalGagal();
      renderLanjutkan();
      return Promise.resolve();
    }
    return panggilApi('portal_status', {})
      .then(function (data) { renderPortal(data); renderLanjutkan(); })
      .catch(function () { renderPortalGagal(); renderLanjutkan(); });
  }

  /* ------------------------------ Masuk admin ------------------------------ */
  function pesanUntukKodeLogin(kode, pesanAsli) {
    switch (kode) {
      case 'JWT_SECRET_BELUM_DIAKTIFKAN':
        return 'Server belum dikonfigurasi: jalankan 05_seed_admin.sql terlebih dahulu.';
      case 'KREDENSIAL_SALAH':
        return 'Nama pengguna atau kata sandi salah.';
      case 'DATA_TIDAK_LENGKAP':
        return 'Nama pengguna dan kata sandi wajib diisi.';
      case 'JARINGAN':
      case 'KESALAHAN_SERVER':
        return 'Tidak dapat terhubung ke server. Coba lagi.';
      default:
        if (kode && kode.indexOf('HTTP_') === 0) {
          return 'Tidak dapat terhubung ke server. Coba lagi.';
        }
        return pesanAsli || 'Tidak dapat terhubung ke server. Coba lagi.';
    }
  }

  function tampilGalatMasuk(pesan) {
    var el = $('galat-masuk');
    if (!el) return;
    el.textContent = pesan;
    el.hidden = false;
  }

  function sembunyikanGalatMasuk() {
    var el = $('galat-masuk');
    if (!el) return;
    el.textContent = '';
    el.hidden = true;
  }

  function bukaAdmin(pengguna) {
    teks($('nama-admin'), (pengguna && (pengguna.nama || pengguna.username)) || 'Admin');
    tampilkan('tampilan-admin');
    /* D-3: buka menu admin (dasbor) sesudah masuk. */
    if (typeof tampilMenuAdmin === 'function') tampilMenuAdmin('dasbor');
  }

  function cobaPulihkanSesi() {
    var token = tokenSesi();
    if (!token) return Promise.resolve(false);
    return panggilApi('me', {}, token)
      .then(function (data) {
        bukaAdmin(data.pengguna);
        return true;
      })
      .catch(function (err) {
        if (err && err.code === 'TOKEN_TIDAK_SAH') sesiHapus();
        tampilkan('tampilan-portal');
        return false;
      });
  }

  function kirimMasukAdmin(e) {
    if (e) e.preventDefault();
    sembunyikanGalatMasuk();
    var nama = $('masuk-nama');
    var sandi = $('masuk-sandi');
    var tombol = $('tombol-masuk');
    var username = nama ? nama.value.trim() : '';
    var password = sandi ? sandi.value : '';
    if (!username || !password) {
      tampilGalatMasuk('Nama pengguna dan kata sandi wajib diisi.');
      return;
    }
    if (tombol) {
      tombol.disabled = true;
      tombol.textContent = 'Memeriksa…';
    }
    panggilApi('admin_login', { username: username, password: password })
      .then(function (data) {
        sesiSimpan({ token: data.token, pengguna: data.pengguna });
        if (sandi) sandi.value = '';
        return panggilApi('me', {}, data.token);
      })
      .then(function (data) {
        bukaAdmin(data.pengguna);
        tampilToast('Selamat datang, ' + ((data.pengguna && data.pengguna.nama) || 'Admin') + '.');
      })
      .catch(function (err) {
        tampilGalatMasuk(pesanUntukKodeLogin(err && err.code, err && err.message));
      })
      .then(function () {
        if (tombol) {
          tombol.disabled = false;
          tombol.textContent = 'Masuk';
        }
      });
  }

  function keluarAdmin() {
    sesiHapus();
    tampilkan('tampilan-portal');
    muatPortal();
  }

  /* ==========================================================================
   * IRISAN D-2 — Alur siswa (ruang ujian)
   * --------------------------------------------------------------------------
   * Alur: portal -> formulir identitas -> confirm_participant -> Mulai Ujian
   * -> participant_login + start_exam -> ruang ujian -> submit_exam ->
   * halaman selesai. Pemulihan lewat recover_session + identitas sesi di
   * localStorage (lihat muatIdentitasSesi).
   *
   * Aksi RPC yang dipakai irisan ini (lihat deployment/sql/04_rpc.sql):
   *   confirm_participant, participant_login, start_exam, recover_session,
   *   submit_exam, log_violation, hasil_saya, portal_status (cek koneksi)
   *
   * Akses tabel LANGSUNG (anon, sesuai 02-rls.sql — HANYA yang diizinkan):
   *   SELECT subjects/questions/question_options aktif (baca soal)
   *   UPSERT answers + question_time_logs (autosave + penanda waktu)
   *   TIDAK PERNAH: answer_keys, exam_sessions, results, participants,
   *   exams (SELECT langsung). Pemulihan jawaban HANYA lewat recover_session.
   *
   * DESAIN ACAK DETERMINISTIK (dicatat di sini supaya tidak hilang):
   *   Bila exams.acak_soal / acak_pilihan aktif, urutan soal dan urutan
   *   tampil pilihan diacak dengan PRNG mulberry32 yang di-seed dari id sesi
   *   (angka). Refresh / pemulihan memakai id sesi yang SAMA, sehingga
   *   himpunan soal yang disajikan + urutan tampilnya SAMA PERSIS setiap
   *   kali. Label pilihan (A/B/C/D) selalu melekat pada teksnya — yang
   *   diacak hanya URUTAN TAMPIL, jawaban menyimpan LABEL.
   *   Himpunan soal yang disajikan dikirim sebagai soal_ids saat submit_exam
   *   supaya koreksi server menilai tepat soal itu.
   *
   * PENYIMPANAN LOKAL:
   *   localStorage HANYA menyimpan identitas sesi {nomor_peserta, token,
   *   session_id, exam (cuplikan konfigurasi), indeksTerakhir}. Jawaban
   *   TIDAK PERNAH disimpan di localStorage — jawaban hanya di Supabase
   *   (tabel answers). Antrean autosave yang belum terkirim hanya ada di
   *   memori dan hilang bila tab ditutup sebelum terkirim.
   * ========================================================================== */

  var KUNCI_SESI_PESERTA = 'cbt-tka.sesi-peserta.v1';
  var TEKS_DIALOG_SELESAI = 'Apakah Anda yakin ingin menyelesaikan ujian?';
  var DEBOUNCE_AUTOSAVE_MS = 600;
  var DEDUPE_PELANGGARAN_MS = 5000;
  var INTERVAL_KONEKSI_MS = 30000;
  var INTERVAL_WAKTU_SOAL_MS = 30000;

  /* ------------------------------ Identitas sesi (localStorage) ------------------------------ */
  function muatIdentitasSesi() {
    try {
      var mentah = localStorage.getItem(KUNCI_SESI_PESERTA);
      return mentah ? JSON.parse(mentah) : null;
    } catch (e) {
      return null;
    }
  }

  function simpanIdentitasSesi(identitas) {
    try { localStorage.setItem(KUNCI_SESI_PESERTA, JSON.stringify(identitas)); } catch (e) { /* abaikan */ }
  }

  function hapusIdentitasSesi() {
    try { localStorage.removeItem(KUNCI_SESI_PESERTA); } catch (e) { /* abaikan */ }
  }

  function perbaruiIndeksTerakhir(indeks) {
    var identitas = muatIdentitasSesi();
    if (identitas) {
      identitas.indeksTerakhir = indeks;
      simpanIdentitasSesi(identitas);
    }
  }

  /* ------------------------------ REST langsung (baca soal + autosave) ------------------------------ */
  function restDasar() {
    return String(KONFIG.SUPABASE_URL || '').replace(/\/$/, '') + '/rest/v1/';
  }

  function kepalaRest() {
    return {
      'apikey': KONFIG.SUPABASE_ANON_KEY,
      'Authorization': 'Bearer ' + KONFIG.SUPABASE_ANON_KEY,
      'Content-Type': 'application/json'
    };
  }

  function restGet(jalur) {
    return fetch(restDasar() + jalur, { headers: kepalaRest() })
      .then(function (res) {
        if (!res.ok) {
          var galat = new Error('HTTP ' + res.status);
          galat.code = 'HTTP_' + res.status;
          throw galat;
        }
        return res.json();
      })
      .catch(function (err) {
        if (err && err.code) throw err;
        var galat2 = new Error('Tidak dapat terhubung ke server.');
        galat2.code = 'JARINGAN';
        throw galat2;
      });
  }

  /* restUpsert DIHAPUS 11 Des 2026: simpan jawaban/waktu kini lewat RPC
     save_answer / save_waktu_soal (lihat kirimAntrean dan
     simpanWaktuSoalAktif). Upsert REST tidak pernah jalan live karena
     butuh policy SELECT yang sengaja tidak ada pada tabel jawaban. */

  /* ------------------------------ Fungsi murni (diuji unit) ------------------------------ */
  /* mulberry32 — PRNG kecil yang deterministik untuk satu seed. */
  function mulberry32(benih) {
    var a = benih >>> 0;
    return function () {
      a |= 0;
      a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /* Fisher-Yates dengan PRNG ber-seed: seed sama -> urutan sama persis. */
  function acakDenganSeed(daftar, benih) {
    var keluar = daftar.slice();
    var rand = mulberry32(benih);
    for (var i = keluar.length - 1; i > 0; i--) {
      var j = Math.floor(rand() * (i + 1));
      var tmp = keluar[i];
      keluar[i] = keluar[j];
      keluar[j] = tmp;
    }
    return keluar;
  }

  /* Cerminan _dijawab di 04_rpc.sql: pilihan tidak kosong, atau teks isi. */
  function apakahDijawab(jawaban) {
    if (!jawaban) return false;
    if (Array.isArray(jawaban.pilihan)) return jawaban.pilihan.length > 0;
    if (typeof jawaban.teks === 'string') return jawaban.teks.trim() !== '';
    return false;
  }

  /* Cerminan tingkat di log_violation 04_rpc.sql. */
  function tingkatPelanggaran(jumlah) {
    if (jumlah <= 1) return 'Peringatan';
    if (jumlah === 2) return 'Peringatan lanjutan';
    return 'Dicatat untuk diperiksa administrator';
  }

  function labelStatusSinkron(status) {
    var peta = {
      tersimpan: 'Tersimpan',
      menyimpan: 'Menyimpan…',
      menunggu: 'Menunggu sinkronisasi',
      gagal: 'Gagal — kirim ulang'
    };
    return peta[status] || status;
  }

  /* Pemetaan 4 keadaan status sinkronisasi (murni, untuk uji unit):
     sedang menyimpan -> 'menyimpan'; gagal terakhir -> 'gagal';
     ada antrean -> 'menunggu'; selain itu -> 'tersimpan'. */
  function tentukanStatusSinkron(tertunda, sedangMenyimpan, gagal) {
    if (sedangMenyimpan > 0) return 'menyimpan';
    if (gagal) return 'gagal';
    if (tertunda > 0) return 'menunggu';
    return 'tersimpan';
  }

  function formatSisa(ms) {
    if (ms == null || ms < 0) ms = 0;
    var detik = Math.floor(ms / 1000);
    var jam = Math.floor(detik / 3600);
    var menit = Math.floor((detik % 3600) / 60);
    var sisa = detik % 60;
    function dua(n) { return (n < 10 ? '0' : '') + n; }
    return jam > 0 ? jam + ':' + dua(menit) + ':' + dua(sisa) : dua(menit) + ':' + dua(sisa);
  }

  function formatDurasi(totalDetik) {
    if (totalDetik == null) return '—';
    var d = Math.max(0, Math.floor(totalDetik));
    var jam = Math.floor(d / 3600);
    var menit = Math.floor((d % 3600) / 60);
    var detik = d % 60;
    if (jam > 0) return jam + ' jam ' + menit + ' menit';
    if (menit > 0) return menit + ' menit ' + detik + ' detik';
    return detik + ' detik';
  }

  function isiDaftar(el, baris) {
    if (!el) return;
    el.innerHTML = '';
    baris.forEach(function (pasangan) {
      var dt = document.createElement('dt');
      dt.textContent = pasangan[0];
      var dd = document.createElement('dd');
      dd.textContent = String(pasangan[1]);
      el.appendChild(dt);
      el.appendChild(dd);
    });
  }

  /* ------------------------------ Keadaan ruang ujian ------------------------------ */
  var ujian = null; /* state ruang ujian aktif (lihat masukRuangUjian) */
  var konfirmasiSementara = null; /* kredensial + peserta + ujian sebelum mulai */
  var pilihanUjian = null; /* ujian yang dipilih di portal (latihan tanpa token) */
  var tautanMapelDiproses = false; /* ?mapel=BIN|MTK hanya sekali */
  var antrean = {}; /* question_id -> {jawaban_json, ditandai}, HANYA di memori */
  var sedangMenyimpan = 0;
  var sinkronGagal = false;
  var pewaktuDebounce = null;
  var koneksi = 'memeriksa'; /* daring | luring | memeriksa */
  var pewaktuKoneksi = null;
  var pewaktuWaktuSoal = null;
  var pelanggaranTerakhir = {}; /* jenis -> cap waktu ms, dedupe 5 detik */
  var dalamLayarPenuh = false;
  var layarPenuhDitolak = false;

  /* ------------------------------ Pesan galat peserta ------------------------------ */
  function pesanUntukKodePeserta(kode, pesanAsli) {
    switch (kode) {
      case 'KREDENSIAL_SALAH':
        return ujianLatihan(pilihanUjian)
          ? 'Nama lengkap atau nomor peserta salah. Periksa kembali isian Anda.'
          : 'Nama, nomor peserta, atau token ujian salah.';
      case 'BATAS_PERCOBAAN_HABIS':
        return 'Batas percobaan ujian sudah habis.';
      case 'SUDAH_SELESAI':
        return 'Ujian pada percobaan ini sudah selesai.';
      case 'SESI_TIDAK_DITEMUKAN':
        return 'Sesi ujian tidak ditemukan.';
      case 'SESI_BELUM_DIMULAI':
        return 'Ujian belum dimulai.';
      case 'TERLAMBAT':
        return 'Batas waktu pengiriman sudah lewat.';
      case 'SOAL_KOSONG':
        return 'Tidak ada soal aktif untuk mata pelajaran ini.';
      case 'JARINGAN':
      case 'KESALAHAN_SERVER':
        return 'Tidak dapat terhubung ke server. Coba lagi.';
      default:
        if (kode && kode.indexOf('HTTP_') === 0) {
          return 'Tidak dapat terhubung ke server. Coba lagi.';
        }
        return pesanAsli || 'Tidak dapat terhubung ke server. Coba lagi.';
    }
  }

  function tampilGalatIdentitas(pesan) {
    var el = $('galat-identitas');
    if (!el) return;
    el.textContent = pesan;
    el.hidden = false;
  }

  function tampilGalatKonfirmasi(pesan) {
    var el = $('galat-konfirmasi');
    if (!el) return;
    el.textContent = pesan;
    el.hidden = false;
  }

  function tampilPesanLanjutkan(pesan) {
    var el = $('pesan-lanjutkan');
    if (!el) return;
    el.textContent = pesan;
    el.hidden = false;
  }

  /* ------------------------------ Portal: blok LANJUTKAN UJIAN ------------------------------ */
  function renderLanjutkan() {
    var blok = $('blok-lanjutkan');
    if (!blok) return;
    var identitas = muatIdentitasSesi();
    if (!identitas || !identitas.session_id) {
      blok.hidden = true;
      return;
    }
    var teksEl = $('teks-lanjutkan');
    if (teksEl) {
      teksEl.textContent = identitas.exam
        ? ('Ujian: ' + identitas.exam.nama + ' — ' + (identitas.exam.nama_mapel || ''))
        : 'Sesi ujian tersimpan di perangkat ini.';
    }
    var pesan = $('pesan-lanjutkan');
    if (pesan) pesan.hidden = true;
    blok.hidden = false;
  }

  /* ------------------------------ Identitas -> konfirmasi -> mulai ------------------------------ */
  function bukaIdentitas(ujianDipilih) {
    konfirmasiSementara = null;
    pilihanUjian = ujianDipilih || null;
    var galat = $('galat-identitas');
    if (galat) { galat.textContent = ''; galat.hidden = true; }
    var latihan = ujianLatihan(pilihanUjian);
    teks($('judul-identitas'), pilihanUjian
      ? (latihan ? 'Latihan ' + (pilihanUjian.nama_mapel || '') : pilihanUjian.nama)
      : 'Identitas Peserta');
    teks($('petunjuk-identitas'), latihan
      ? 'Isi nama lengkap dan nomor peserta. Tidak perlu token.'
      : 'Isi nama, nomor peserta, dan token ujian yang diberikan pengawas.');
    var kolomToken = $('kolom-token');
    if (kolomToken) kolomToken.hidden = latihan;
    var inputToken = $('identitas-token');
    if (inputToken) inputToken.required = !latihan;
    tampilkan('tampilan-identitas');
    var nama = $('identitas-nama');
    if (nama) nama.focus();
  }

  function kirimIdentitas(e) {
    if (e) e.preventDefault();
    var galat = $('galat-identitas');
    if (galat) { galat.textContent = ''; galat.hidden = true; }
    var nama = $('identitas-nama') ? $('identitas-nama').value.trim() : '';
    var nomor = $('identitas-nomor') ? $('identitas-nomor').value.trim() : '';
    /* Latihan tanpa token: pilihan mata pelajaran di portal menjadi
       penanda 'LATIHAN:<id>' yang dikenali server. Ujian resmi tetap
       memakai token yang diketik peserta. */
    var latihan = ujianLatihan(pilihanUjian);
    var token = latihan
      ? 'LATIHAN:' + pilihanUjian.id
      : ($('identitas-token') ? $('identitas-token').value.trim() : '');
    if (!nama || !nomor || !token) {
      tampilGalatIdentitas(latihan
        ? 'Nama lengkap dan nomor peserta wajib diisi.'
        : 'Nama, nomor peserta, dan token ujian wajib diisi.');
      return;
    }
    var tombol = $('tombol-periksa-identitas');
    if (tombol) { tombol.disabled = true; tombol.textContent = 'Memeriksa…'; }
    panggilApi('confirm_participant', { nomor_peserta: nomor, token: token })
      .then(function (data) {
        konfirmasiSementara = {
          nama: nama,
          nomor_peserta: nomor,
          token: token,
          participant: data.participant,
          exam: data.exam
        };
        isiDaftar($('daftar-konfirmasi'), [
          ['Nama', data.participant.nama],
          ['Nomor peserta', data.participant.nomor_peserta],
          ['Kelas', data.participant.kelas || '—'],
          ['Ujian', data.exam.nama],
          ['Mata pelajaran', data.exam.nama_mapel || '—'],
          ['Durasi', durasiTampil(data.exam)],
          ['Jumlah soal', jumlahSoalTampil(data.exam)],
          ['Tanggal', ujianLatihan(data.exam) ? 'Kapan saja' : (formatTanggal(data.exam.tanggal) || '—')]
        ]);
        var galatK = $('galat-konfirmasi');
        if (galatK) { galatK.textContent = ''; galatK.hidden = true; }
        tampilkan('tampilan-konfirmasi');
      })
      .catch(function (err) {
        tampilGalatIdentitas(pesanUntukKodePeserta(err && err.code, err && err.message));
      })
      .then(function () {
        if (tombol) { tombol.disabled = false; tombol.textContent = 'Periksa Identitas'; }
      });
  }

  function mintaLayarPenuh() {
    try {
      if (!document.documentElement.requestFullscreen) return;
      var janji = document.documentElement.requestFullscreen();
      if (janji && janji.catch) {
        janji.catch(function () { layarPenuhDitolak = true; });
      }
    } catch (e) {
      layarPenuhDitolak = true;
    }
  }

  function klikMulaiUjian() {
    if (!konfirmasiSementara) return;
    var tombol = $('tombol-mulai-ujian');
    if (tombol) { tombol.disabled = true; tombol.textContent = 'Memulai…'; }
    /* Minta layar penuh dari gestur klik ini. Bila ditolak, ujian tetap
       berjalan — dicatat di panel ruang ujian, bukan diblokir.
       Mode latihan: tidak ada layar penuh paksa. */
    if (!ujianLatihan(konfirmasiSementara.exam)) mintaLayarPenuh();
    var k = konfirmasiSementara;
    panggilApi('participant_login', { nama: k.nama, nomor_peserta: k.nomor_peserta, token: k.token })
      .then(function (data) {
        return panggilApi('start_exam', {
          nomor_peserta: k.nomor_peserta,
          token: k.token,
          percobaan: data.percobaanBerikutnya
        });
      })
      .then(function (data) {
        simpanIdentitasSesi({
          nomor_peserta: k.nomor_peserta,
          token: k.token,
          session_id: data.session.id,
          exam: data.exam,
          indeksTerakhir: 0
        });
        return masukRuangUjian(
          { nama: k.nama, nomor_peserta: k.nomor_peserta, token: k.token },
          data.exam, data.session, data.waktuServer, null, null
        );
      })
      .catch(function (err) {
        tampilGalatKonfirmasi(pesanUntukKodePeserta(err && err.code, err && err.message));
        if (tombol) { tombol.disabled = false; tombol.textContent = 'Mulai Ujian'; }
      });
  }

  /* ------------------------------ Pemulihan sesi ------------------------------ */
  function lanjutkanUjian() {
    var identitas = muatIdentitasSesi();
    if (!identitas) return;
    var tombol = $('tombol-lanjutkan');
    if (tombol) { tombol.disabled = true; tombol.textContent = 'Memulihkan…'; }
    panggilApi('recover_session', {
      nomor_peserta: identitas.nomor_peserta,
      token: identitas.token,
      session_id: identitas.session_id
    })
      .then(function (data) {
        if (data.session.status === 'selesai') {
          /* Sesi sudah selesai: tampilkan halaman selesai dari hasil
             tersimpan (hasil_saya), lalu hapus identitas sesi. */
          return panggilApi('hasil_saya', {
            nomor_peserta: identitas.nomor_peserta,
            token: identitas.token,
            session_id: identitas.session_id
          }).then(function (hasil) {
            hapusIdentitasSesi();
            tampilkanSelesaiDariHasil(hasil, data.session);
          }).catch(function () {
            hapusIdentitasSesi();
            tampilkan('tampilan-portal');
            muatPortal();
          });
        }
        var exam = identitas.exam;
        var mulaiDari = function (examDipakai) {
          /* Sesi 'siap' (belum pernah dimulai) tidak punya batas_akhir:
             mulai lewat start_exam supaya timer dihitung server. */
          if (data.session.status === 'siap') {
            return panggilApi('start_exam', {
              nomor_peserta: identitas.nomor_peserta,
              token: identitas.token,
              percobaan: data.session.percobaan
            }).then(function (dataMulai) {
              return masukRuangUjian(
                { nama: '', nomor_peserta: identitas.nomor_peserta, token: identitas.token },
                examDipakai, dataMulai.session, dataMulai.waktuServer, data.jawaban, data.waktu
              );
            });
          }
          return masukRuangUjian(
            { nama: '', nomor_peserta: identitas.nomor_peserta, token: identitas.token },
            examDipakai, data.session, data.waktuServer, data.jawaban, data.waktu
          );
        };
        if (!exam) {
          /* Cuplikan ujian tidak tersimpan (identitas lama): coba ambil
             ujian aktif dari portal bila id-nya cocok dengan sesi. */
          return panggilApi('portal_status', {}).then(function (ps) {
            var cocok = daftarUjianAktif(ps).filter(function (e) {
              return e.id === data.session.exam_id;
            })[0];
            if (cocok) {
              return mulaiDari(cocok);
            }
            hapusIdentitasSesi();
            tampilPesanLanjutkan('Data ujian tersimpan tidak lengkap — mulai ulang dari portal.');
            renderLanjutkan();
          });
        }
        return mulaiDari(exam);
      })
      .catch(function (err) {
        if (err && err.code === 'SESI_TIDAK_DITEMUKAN') {
          hapusIdentitasSesi();
          tampilPesanLanjutkan('Sesi ujian tidak ditemukan — identitas sesi tersimpan dihapus.');
        } else {
          tampilPesanLanjutkan(pesanUntukKodePeserta(err && err.code, err && err.message));
        }
        renderLanjutkan();
      })
      .then(function () {
        if (tombol) { tombol.disabled = false; tombol.textContent = 'LANJUTKAN UJIAN'; }
      });
  }

  /* ------------------------------ Muat soal (REST anon) ------------------------------ */
  function muatSoal(subjectId) {
    var pilih = 'select=id,nomor,tipe,pertanyaan,gambar_blob_key,bobot';
    return restGet('questions?subject_id=eq.' + encodeURIComponent(subjectId) +
      '&aktif=eq.true&' + pilih + '&order=nomor.asc,id.asc')
      .then(function (daftar) {
        if (!daftar || !daftar.length) {
          var galat = new Error('Tidak ada soal aktif untuk mata pelajaran ini.');
          galat.code = 'SOAL_KOSONG';
          throw galat;
        }
        var ids = daftar.map(function (s) { return s.id; }).join(',');
        return restGet('question_options?question_id=in.(' + ids +
          ')&select=question_id,label,teks,urutan&order=urutan.asc,id.asc')
          .then(function (pilihan) {
            var perSoal = {};
            pilihan.forEach(function (p) {
              (perSoal[p.question_id] = perSoal[p.question_id] || []).push(p);
            });
            daftar.forEach(function (s) { s.pilihan = perSoal[s.id] || []; });
            return daftar;
          });
      });
  }

  /* Susun soal yang disajikan: acak deterministik ber-seed id sesi.
     Label pilihan tidak pernah diubah — hanya urutan tampilnya.
     Salinan soal dibuat supaya susunan tidak mengubah daftar asal. */
  function susunSoal(semua, exam, benih) {
    var daftar = semua.map(function (s) {
      var salinan = {};
      Object.keys(s).forEach(function (kunci) { salinan[kunci] = s[kunci]; });
      salinan.pilihan = (s.pilihan || []).slice();
      return salinan;
    });
    if (exam.acak_soal) daftar = acakDenganSeed(daftar, benih);
    if (exam.jumlah_soal > 0 && exam.jumlah_soal < daftar.length) {
      daftar = daftar.slice(0, exam.jumlah_soal);
    }
    if (exam.acak_pilihan) {
      daftar.forEach(function (s) {
        s.pilihan = acakDenganSeed(s.pilihan, benih + s.id);
      });
    }
    return daftar;
  }

  /* ------------------------------ Masuk ruang ujian ------------------------------ */
  function masukRuangUjian(kredensial, exam, session, waktuServer, jawabanPulih, waktuPulih) {
    /* Pengaman data rusak: sesi berlangsung tanpa batas_akhir tidak bisa
       ditimer — perbaiki lewat start_exam (server menghitung ulang batas
       dari waktu_mulai + durasi) sebelum masuk ruang ujian. */
    if (!session.batas_akhir && session.status !== 'selesai') {
      return panggilApi('start_exam', {
        nomor_peserta: kredensial.nomor_peserta,
        token: kredensial.token,
        percobaan: session.percobaan
      }).then(function (dataMulai) {
        return masukRuangUjian(kredensial, exam, dataMulai.session,
          dataMulai.waktuServer, jawabanPulih, waktuPulih);
      });
    }
    ujian = {
      kredensial: kredensial,
      exam: exam,
      session: session,
      soal: [],
      soalIds: [],
      jawaban: {},
      waktu: {},
      waktuTerkirim: {},
      indeks: 0,
      offsetMs: new Date(waktuServer).getTime() - Date.now(),
      timerId: null,
      diperingatkan10: false,
      diperingatkan5: false,
      selesai: false,
      mengirim: false,
      soalDibukaId: null,
      soalDibukaSejak: null
    };
    antrean = {};
    sedangMenyimpan = 0;
    sinkronGagal = false;
    pelanggaranTerakhir = {};
    (jawabanPulih || []).forEach(function (j) {
      ujian.jawaban[j.question_id] = {
        jawaban_json: j.jawaban_json || {},
        ditandai: !!j.ditandai
      };
    });
    (waktuPulih || []).forEach(function (w) {
      ujian.waktu[w.question_id] = w.total_detik || 0;
    });

    tampilkan('tampilan-ujian');
    teks($('ujian-judul-bilah'), exam.nama + ' — ' + (exam.nama_mapel || ''));
    teks($('ujian-peserta-bilah'), kredensial.nama
      ? (kredensial.nama + ' (' + kredensial.nomor_peserta + ')')
      : ('Nomor peserta ' + kredensial.nomor_peserta));
    perbaruiChipPelanggaran();
    perbaruiStatusSinkron();
    var catatan = $('catatan-layar-penuh');
    if (catatan) {
      if (layarPenuhDitolak) {
        catatan.textContent = 'Layar penuh tidak dapat diaktifkan di perangkat ini — ujian tetap berjalan. Beri tahu pengawas bila diminta.';
        catatan.hidden = false;
      } else {
        catatan.hidden = true;
      }
    }

    return muatSoal(exam.subject_id).then(function (semua) {
      ujian.soal = susunSoal(semua, exam, session.id);
      ujian.soalIds = ujian.soal.map(function (s) { return s.id; });
      var mulai = 0;
      var identitas = muatIdentitasSesi();
      if (identitas && identitas.session_id === session.id &&
          identitas.indeksTerakhir != null &&
          identitas.indeksTerakhir < ujian.soal.length) {
        mulai = identitas.indeksTerakhir;
      }
      renderNav();
      tampilkanSoal(mulai);
      mulaiTimer();
      ikatPengawasUjian();
      periksaKoneksi();
      pewaktuKoneksi = setInterval(periksaKoneksi, INTERVAL_KONEKSI_MS);
      pewaktuWaktuSoal = setInterval(function () { simpanWaktuSoalAktif(false); }, INTERVAL_WAKTU_SOAL_MS);
    }).catch(function (err) {
      tampilToast('Gagal memuat soal: ' + pesanUntukKodePeserta(err && err.code, err && err.message));
      tampilkan('tampilan-portal');
      muatPortal();
    });
  }

  /* ------------------------------ Timer (waktu server) ------------------------------ */
  function mulaiTimer() {
    hentikanTimer();
    ujian.timerId = setInterval(tickTimer, 1000);
    tickTimer();
  }

  function hentikanTimer() {
    if (ujian && ujian.timerId) {
      clearInterval(ujian.timerId);
      ujian.timerId = null;
    }
  }

  function tickTimer() {
    if (!ujian || ujian.selesai) return;
    var sisa = new Date(ujian.session.batas_akhir).getTime() - (Date.now() + ujian.offsetMs);
    var chip = $('chip-timer');
    if (chip) {
      chip.textContent = 'Sisa ' + formatSisa(sisa);
      chip.classList.toggle('timer-merah', sisa <= 5 * 60 * 1000);
      chip.classList.toggle('timer-amber', sisa > 5 * 60 * 1000 && sisa <= 10 * 60 * 1000);
    }
    if (sisa <= 10 * 60 * 1000 && !ujian.diperingatkan10) {
      ujian.diperingatkan10 = true;
      tampilToast('Sisa waktu 10 menit.');
    }
    if (sisa <= 5 * 60 * 1000 && !ujian.diperingatkan5) {
      ujian.diperingatkan5 = true;
      tampilToast('Sisa waktu 5 menit. Segera selesaikan ujian.');
    }
    if (sisa <= 0) {
      hentikanTimer();
      kirimUjian(true);
    }
  }

  /* ------------------------------ Render soal ------------------------------ */
  function soalAktif() {
    if (!ujian || !ujian.soal.length) return null;
    return ujian.soal[ujian.indeks];
  }

  function hitungJawaban() {
    var dijawab = 0;
    var ditandai = 0;
    ujian.soal.forEach(function (s) {
      var j = ujian.jawaban[s.id];
      if (j && apakahDijawab(j.jawaban_json)) dijawab++;
      if (j && j.ditandai) ditandai++;
    });
    return {
      dijawab: dijawab,
      belum: ujian.soal.length - dijawab,
      ditandai: ditandai,
      total: ujian.soal.length
    };
  }

  function tampilkanSoal(indeks) {
    if (!ujian) return;
    if (indeks < 0) indeks = 0;
    if (indeks > ujian.soal.length - 1) indeks = ujian.soal.length - 1;
    simpanWaktuSoalAktif(true);
    ujian.indeks = indeks;
    ujian.soalDibukaId = ujian.soal[indeks].id;
    ujian.soalDibukaSejak = Date.now();
    renderSoal();
    renderNav();
    perbaruiIndeksTerakhir(indeks);
    window.scrollTo(0, 0);
  }

  function renderSoal() {
    var s = soalAktif();
    if (!s) return;
    teks($('soal-nomor'), 'Soal ' + (ujian.indeks + 1) + ' dari ' + ujian.soal.length +
      (s.bobot != null && s.bobot !== 1 ? '  •  Bobot ' + s.bobot : ''));
    var j = ujian.jawaban[s.id] || { jawaban_json: {}, ditandai: false };
    var tanda = $('soal-tanda');
    if (tanda) tanda.hidden = !j.ditandai;

    var isi = $('soal-isi');
    if (!isi) return;
    isi.innerHTML = '';

    var teksSoal = document.createElement('p');
    teksSoal.className = 'soal-pertanyaan';
    teksSoal.textContent = s.pertanyaan;
    isi.appendChild(teksSoal);

    /* Gambar soal: hanya nama berkas mtk-NN.png yang diizinkan. */
    if (s.gambar_blob_key && /^mtk-\d+\.png$/.test(s.gambar_blob_key)) {
      var src = 'assets/gambar-matematika/' + s.gambar_blob_key;
      var gambar = document.createElement('img');
      gambar.className = 'gambar-soal';
      gambar.src = src;
      gambar.alt = 'Gambar soal ' + (ujian.indeks + 1) + ' — ketuk untuk memperbesar';
      gambar.addEventListener('click', function () { bukaModalGambar(src); });
      isi.appendChild(gambar);
      var petunjuk = document.createElement('p');
      petunjuk.className = 'teks-redup teks-kecil';
      petunjuk.textContent = 'Ketuk gambar untuk memperbesar.';
      isi.appendChild(petunjuk);
    }

    if (s.tipe === 'pg' || s.tipe === 'pg_kompleks') {
      var jamak = s.tipe === 'pg_kompleks';
      var daftar = document.createElement('div');
      daftar.className = 'pilihan-daftar';
      if (jamak) {
        var info = document.createElement('p');
        info.className = 'teks-redup teks-kecil';
        info.textContent = 'Pilih semua jawaban yang benar.';
        daftar.appendChild(info);
      }
      s.pilihan.forEach(function (opt) {
        var label = document.createElement('label');
        label.className = 'pilihan';
        var input = document.createElement('input');
        input.type = jamak ? 'checkbox' : 'radio';
        input.name = 'pilihan-' + s.id;
        input.value = opt.label;
        var dipilih = (j.jawaban_json.pilihan || []);
        input.checked = dipilih.indexOf(opt.label) !== -1;
        input.addEventListener('change', function () {
          var semua = [];
          var inputs = daftar.querySelectorAll('input');
          for (var k = 0; k < inputs.length; k++) {
            if (inputs[k].checked) semua.push(inputs[k].value);
          }
          ubahJawaban(s.id, { pilihan: semua });
        });
        var huruf = document.createElement('span');
        huruf.className = 'pilihan-huruf';
        huruf.textContent = opt.label;
        var teksOpt = document.createElement('span');
        teksOpt.className = 'pilihan-teks';
        teksOpt.textContent = opt.teks;
        label.appendChild(input);
        label.appendChild(huruf);
        label.appendChild(teksOpt);
        daftar.appendChild(label);
      });
      isi.appendChild(daftar);
    } else if (s.tipe === 'isian') {
      var inputTeks = document.createElement('input');
      inputTeks.type = 'text';
      inputTeks.className = 'input-jawaban';
      inputTeks.placeholder = 'Tulis jawaban singkat Anda';
      inputTeks.maxLength = 200;
      inputTeks.value = (typeof j.jawaban_json.teks === 'string') ? j.jawaban_json.teks : '';
      inputTeks.setAttribute('aria-label', 'Jawaban isian singkat');
      inputTeks.addEventListener('input', function () {
        ubahJawaban(s.id, { teks: inputTeks.value });
      });
      isi.appendChild(inputTeks);
    } else if (s.tipe === 'uraian') {
      var area = document.createElement('textarea');
      area.className = 'input-jawaban';
      area.rows = 5;
      area.placeholder = 'Tulis jawaban Anda';
      area.value = (typeof j.jawaban_json.teks === 'string') ? j.jawaban_json.teks : '';
      area.setAttribute('aria-label', 'Jawaban uraian');
      area.addEventListener('input', function () {
        ubahJawaban(s.id, { teks: area.value });
      });
      isi.appendChild(area);
    }
  }

  function renderNav() {
    var grid = $('nav-grid');
    if (!grid || !ujian) return;
    grid.innerHTML = '';
    ujian.soal.forEach(function (s, i) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'nav-nomor';
      b.textContent = String(i + 1);
      var j = ujian.jawaban[s.id];
      if (j && j.ditandai) b.classList.add('nav-ditandai');
      else if (j && apakahDijawab(j.jawaban_json)) b.classList.add('nav-dijawab');
      else b.classList.add('nav-belum');
      if (i === ujian.indeks) b.classList.add('nav-aktif');
      b.setAttribute('aria-label', 'Soal ' + (i + 1));
      b.addEventListener('click', function () { tampilkanSoal(i); });
      grid.appendChild(b);
    });
    var hitung = hitungJawaban();
    teks($('nav-ringkasan'), 'Dijawab ' + hitung.dijawab + ' dari ' + ujian.soal.length +
      ' soal • Belum ' + hitung.belum + ' • Ditandai ' + hitung.ditandai);
    var tombolTandai = $('tombol-tandai');
    if (tombolTandai) {
      var aktif = soalAktif();
      var j2 = aktif && ujian.jawaban[aktif.id];
      tombolTandai.textContent = (j2 && j2.ditandai) ? 'Hapus Tanda Ragu' : 'Tandai Ragu';
    }
    var seb = $('tombol-sebelumnya');
    if (seb) seb.disabled = ujian.indeks === 0;
    var ber = $('tombol-berikutnya');
    if (ber) ber.disabled = ujian.indeks === ujian.soal.length - 1;
  }

  /* ------------------------------ Jawaban + autosave ------------------------------ */
  function ubahJawaban(questionId, jawabanJson) {
    if (!ujian || ujian.selesai) return;
    var lama = ujian.jawaban[questionId] || { jawaban_json: {}, ditandai: false };
    var baru = { jawaban_json: jawabanJson, ditandai: lama.ditandai };
    ujian.jawaban[questionId] = baru;
    antrean[questionId] = baru;
    jadwalAutosave();
    renderNav();
    perbaruiStatusSinkron();
  }

  function toggleTandai() {
    var s = soalAktif();
    if (!s || !ujian || ujian.selesai) return;
    var lama = ujian.jawaban[s.id] || { jawaban_json: {}, ditandai: false };
    var baru = { jawaban_json: lama.jawaban_json, ditandai: !lama.ditandai };
    ujian.jawaban[s.id] = baru;
    antrean[s.id] = baru;
    jadwalAutosave();
    var tanda = $('soal-tanda');
    if (tanda) tanda.hidden = !baru.ditandai;
    renderNav();
    perbaruiStatusSinkron();
  }

  function jadwalAutosave() {
    if (pewaktuDebounce) clearTimeout(pewaktuDebounce);
    pewaktuDebounce = setTimeout(kirimAntrean, DEBOUNCE_AUTOSAVE_MS);
  }

  function kirimAntrean() {
    if (!ujian || ujian.selesai) return Promise.resolve();
    var ids = Object.keys(antrean);
    if (!ids.length) {
      perbaruiStatusSinkron();
      return Promise.resolve();
    }
    if (!navigator.onLine) {
      perbaruiStatusSinkron();
      return Promise.resolve();
    }
    sedangMenyimpan++;
    sinkronGagal = false;
    perbaruiStatusSinkron();
    var tugas = ids.map(function (qid) {
      var item = antrean[qid];
      return panggilApi('save_answer', {
        nomor_peserta: ujian.kredensial.nomor_peserta,
        token: ujian.kredensial.token,
        session_id: ujian.session.id,
        question_id: parseInt(qid, 10),
        jawaban_json: item.jawaban_json,
        ditandai: !!item.ditandai
      })
        .then(function () { delete antrean[qid]; })
        .catch(function () { sinkronGagal = true; });
    });
    return Promise.all(tugas).then(function () {
      sedangMenyimpan--;
      if (!Object.keys(antrean).length) sinkronGagal = false;
      perbaruiStatusSinkron();
    });
  }

  function hitungStatusSinkron() {
    return tentukanStatusSinkron(Object.keys(antrean).length, sedangMenyimpan, sinkronGagal);
  }

  function perbaruiStatusSinkron() {
    if (!ujian) return;
    var status = hitungStatusSinkron();
    var chip = $('chip-sinkron');
    if (chip) {
      chip.textContent = labelStatusSinkron(status);
      chip.className = 'chip chip-sinkron-' + status;
    }
    var rinci = $('nav-sinkron-rinci');
    var tertunda = Object.keys(antrean).length;
    if (rinci) {
      if (status === 'tersimpan') rinci.textContent = 'Semua jawaban tersimpan di server.';
      else if (status === 'menyimpan') rinci.textContent = 'Menyimpan jawaban ke server…';
      else if (status === 'menunggu') rinci.textContent = tertunda + ' jawaban menunggu dikirim.';
      else rinci.textContent = 'Gagal menyimpan. Periksa koneksi lalu tekan Kirim Ulang.';
    }
    var kirimUlang = $('tombol-kirim-ulang');
    if (kirimUlang) kirimUlang.hidden = (status !== 'gagal' && status !== 'menunggu');
    var spanduk = $('spanduk-luring');
    if (spanduk) {
      if (koneksi === 'luring') {
        spanduk.textContent = 'Koneksi putus — ' + tertunda +
          ' jawaban menunggu dikirim. Jawaban yang sudah tersimpan tidak hilang.';
        spanduk.hidden = false;
      } else {
        spanduk.hidden = true;
      }
    }
  }

  /* ------------------------------ Penanda waktu per soal ------------------------------ */
  function simpanWaktuSoalAktif(pindah) {
    if (!ujian || ujian.soalDibukaId == null || ujian.soalDibukaSejak == null) return;
    var qid = ujian.soalDibukaId;
    var tambah = Math.floor((Date.now() - ujian.soalDibukaSejak) / 1000);
    if (tambah > 0) {
      ujian.waktu[qid] = (ujian.waktu[qid] || 0) + tambah;
      var pertama = !ujian.waktuTerkirim[qid];
      var baris = {
        session_id: ujian.session.id,
        question_id: qid,
        total_detik: ujian.waktu[qid],
        terakhir_dibuka_at: new Date().toISOString()
      };
      if (pertama) {
        baris.pertama_dibuka_at = new Date(Date.now() - tambah * 1000).toISOString();
      }
      ujian.waktuTerkirim[qid] = true;
      /* Gagal kirim waktu tidak mengganggu ujian; total lokal tetap
         tersimpan dan dikirim lagi saat pindah soal / berkala. */
      panggilApi('save_waktu_soal', {
        nomor_peserta: ujian.kredensial.nomor_peserta,
        token: ujian.kredensial.token,
        session_id: baris.session_id,
        question_id: baris.question_id,
        total_detik: baris.total_detik,
        pertama_dibuka_at: baris.pertama_dibuka_at || null,
        terakhir_dibuka_at: baris.terakhir_dibuka_at
      })
        .catch(function () { /* abaikan */ });
    }
    if (pindah) {
      ujian.soalDibukaId = null;
      ujian.soalDibukaSejak = null;
    } else {
      ujian.soalDibukaSejak = Date.now();
    }
  }

  /* ------------------------------ Monitoring koneksi ------------------------------ */
  function setKoneksi(statusBaru) {
    var lama = koneksi;
    koneksi = statusBaru;
    var chip = $('chip-koneksi');
    if (chip) {
      chip.textContent = statusBaru === 'daring' ? 'Daring'
        : statusBaru === 'luring' ? 'Luring' : 'Memeriksa…';
      chip.className = 'chip chip-koneksi-' + statusBaru;
    }
    if (lama === 'luring' && statusBaru === 'daring') {
      tampilToast('Koneksi kembali — mengirim jawaban tertunda.');
    }
    perbaruiStatusSinkron();
  }

  /* Daring HANYA sesudah bukti server menjawab (portal_status). */
  function periksaKoneksi() {
    if (!navigator.onLine) {
      setKoneksi('luring');
      return Promise.resolve(false);
    }
    if (koneksi !== 'daring') setKoneksi('memeriksa');
    return panggilApi('portal_status', {})
      .then(function () {
        setKoneksi('daring');
        kirimAntrean();
        return true;
      })
      .catch(function () {
        setKoneksi('luring');
        return false;
      });
  }

  /* ------------------------------ Deteksi pelanggaran ------------------------------ */
  function perbaruiChipPelanggaran() {
    var chip = $('chip-pelanggaran');
    if (!chip) return;
    if (ujian && ujianLatihan(ujian.exam)) {
      chip.hidden = true;
      return;
    }
    chip.hidden = false;
    if (ujian) {
      chip.textContent = 'Pelanggaran: ' + (ujian.session.jumlah_pelanggaran || 0);
    }
  }

  function catatPelanggaran(jenis) {
    if (!ujian || ujian.selesai || ujianLatihan(ujian.exam)) return;
    var kini = Date.now();
    if (pelanggaranTerakhir[jenis] && kini - pelanggaranTerakhir[jenis] < DEDUPE_PELANGGARAN_MS) return;
    pelanggaranTerakhir[jenis] = kini;
    panggilApi('log_violation', {
      jenis: jenis,
      nomor_peserta: ujian.kredensial.nomor_peserta,
      token: ujian.kredensial.token,
      session_id: ujian.session.id
    })
      .then(function (data) {
        if (data && data.dicatat) {
          ujian.session.jumlah_pelanggaran = data.jumlah;
          perbaruiChipPelanggaran();
          tampilToast(data.pesan || tingkatPelanggaran(data.jumlah));
        }
      })
      .catch(function () {
        /* Gagal mencatat: jangan ganggu ujian; hitungan server tetap acuan. */
      });
  }

  function padaFullscreenBerubah() {
    if (!ujian || ujian.selesai) return;
    if (document.fullscreenElement) {
      dalamLayarPenuh = true;
      return;
    }
    if (dalamLayarPenuh) {
      dalamLayarPenuh = false;
      catatPelanggaran('fullscreen');
    }
  }

  function padaVisibilitasBerubah() {
    if (!ujian || ujian.selesai) return;
    if (document.hidden) {
      catatPelanggaran('tab');
    } else {
      periksaKoneksi();
    }
  }

  function padaBlur() {
    if (!ujian || ujian.selesai) return;
    catatPelanggaran('fokus');
  }

  function padaOnline() { periksaKoneksi(); }
  function padaOffline() { setKoneksi('luring'); }

  function padaSebelumTutup(e) {
    if (ujian && !ujian.selesai) {
      e.preventDefault();
      e.returnValue = '';
    }
  }

  function ikatPengawasUjian() {
    document.addEventListener('fullscreenchange', padaFullscreenBerubah);
    document.addEventListener('visibilitychange', padaVisibilitasBerubah);
    window.addEventListener('blur', padaBlur);
    window.addEventListener('online', padaOnline);
    window.addEventListener('offline', padaOffline);
    window.addEventListener('beforeunload', padaSebelumTutup);
  }

  function lepasPengawasUjian() {
    document.removeEventListener('fullscreenchange', padaFullscreenBerubah);
    document.removeEventListener('visibilitychange', padaVisibilitasBerubah);
    window.removeEventListener('blur', padaBlur);
    window.removeEventListener('online', padaOnline);
    window.removeEventListener('offline', padaOffline);
    window.removeEventListener('beforeunload', padaSebelumTutup);
  }

  /* ------------------------------ Gambar diperbesar ------------------------------ */
  function bukaModalGambar(src) {
    var img = $('gambar-besar');
    if (img) img.src = src;
    var m = $('modal-gambar');
    if (m) m.hidden = false;
  }

  function tutupModalGambar() {
    var m = $('modal-gambar');
    if (m) m.hidden = true;
    var img = $('gambar-besar');
    if (img) img.removeAttribute('src');
  }

  /* ------------------------------ Selesai + kirim ------------------------------ */
  function bukaDialogSelesai() {
    if (!ujian || ujian.selesai) return;
    var hitung = hitungJawaban();
    var sisa = new Date(ujian.session.batas_akhir).getTime() - (Date.now() + ujian.offsetMs);
    isiDaftar($('daftar-modal-selesai'), [
      ['Dijawab', hitung.dijawab + ' soal'],
      ['Belum dijawab', hitung.belum + ' soal'],
      ['Ditandai ragu', hitung.ditandai + ' soal'],
      ['Sisa waktu', formatSisa(sisa)]
    ]);
    teks($('modal-selesai-pelanggaran'), 'Jumlah pelanggaran: ' + (ujian.session.jumlah_pelanggaran || 0));
    var galat = $('galat-kirim');
    if (galat) { galat.textContent = ''; galat.hidden = true; }
    var modal = $('modal-selesai');
    if (modal) modal.hidden = false;
    var batal = $('tombol-batal-selesai');
    if (batal) batal.focus();
  }

  function tutupDialogSelesai() {
    var modal = $('modal-selesai');
    if (modal) modal.hidden = true;
  }

  /* Idempoten: tombol dikunci selama mengirim; RPC submit_exam sendiri
     mengembalikan hasil yang sama bila sesi sudah selesai. */
  function kirimUjian(otomatis) {
    if (!ujian || ujian.selesai) return Promise.resolve(null);
    if (ujian.mengirim) return Promise.resolve(null);
    ujian.mengirim = true;
    var tombol = $('tombol-konfirmasi-selesai');
    if (tombol) { tombol.disabled = true; tombol.textContent = 'Mengirim…'; }
    simpanWaktuSoalAktif(true);
    return kirimAntrean().then(function () {
      return panggilApi('submit_exam', {
        nomor_peserta: ujian.kredensial.nomor_peserta,
        token: ujian.kredensial.token,
        session_id: ujian.session.id,
        soal_ids: ujian.soalIds
      });
    }).then(function (data) {
      selesaiUjian(data.hasil, otomatis);
      return data;
    }).catch(function (err) {
      ujian.mengirim = false;
      if (tombol) { tombol.disabled = false; tombol.textContent = 'Ya, Selesaikan Ujian'; }
      var pesan = pesanUntukKodePeserta(err && err.code, err && err.message);
      if (otomatis) {
        tampilToast(pesan);
      } else {
        var galat = $('galat-kirim');
        if (galat) { galat.textContent = pesan; galat.hidden = false; }
      }
      throw err;
    });
  }

  function renderNilai(hasil) {
    var nilaiEl = $('selesai-nilai');
    if (!nilaiEl) return;
    if (hasil && hasil.published && hasil.skor != null) {
      nilaiEl.textContent = 'Nilai Anda: ' + hasil.skor +
        (hasil.menunggu_uraian ? ' (sebagian jawaban uraian masih menunggu penilaian)' : '');
    } else {
      nilaiEl.textContent = 'Nilai akan diumumkan administrator.' +
        (hasil && hasil.menunggu_uraian ? ' Sebagian jawaban uraian masih menunggu penilaian.' : '');
    }
  }

  function selesaiUjian(hasil, otomatis) {
    ujian.selesai = true;
    hentikanTimer();
    lepasPengawasUjian();
    if (pewaktuKoneksi) { clearInterval(pewaktuKoneksi); pewaktuKoneksi = null; }
    if (pewaktuWaktuSoal) { clearInterval(pewaktuWaktuSoal); pewaktuWaktuSoal = null; }
    if (pewaktuDebounce) { clearTimeout(pewaktuDebounce); pewaktuDebounce = null; }
    hapusIdentitasSesi();
    tutupDialogSelesai();
    var hitung = hitungJawaban();
    isiDaftar($('daftar-selesai'), [
      ['Dijawab', hitung.dijawab + ' soal'],
      ['Belum dijawab', hitung.belum + ' soal'],
      ['Ditandai ragu', hitung.ditandai + ' soal'],
      ['Durasi pengerjaan', formatDurasi(hasil ? hasil.durasi_detik : null)],
      ['Jumlah pelanggaran', ujian.session.jumlah_pelanggaran || 0]
    ]);
    renderNilai(hasil);
    teks($('selesai-pesan'), otomatis
      ? 'Waktu ujian habis — jawaban Anda sudah terkirim dan terkunci.'
      : 'Jawaban Anda sudah terkirim dan terkunci.');
    tampilkan('tampilan-selesai');
  }

  /* Halaman selesai untuk sesi yang sudah selesai saat dipulihkan. */
  function tampilkanSelesaiDariHasil(hasil, session) {
    isiDaftar($('daftar-selesai'), [
      ['Jawaban benar', hasil.jumlah_benar != null ? hasil.jumlah_benar + ' soal' : '—'],
      ['Jawaban salah', hasil.jumlah_salah != null ? hasil.jumlah_salah + ' soal' : '—'],
      ['Belum dijawab', hasil.jumlah_kosong != null ? hasil.jumlah_kosong + ' soal' : '—'],
      ['Durasi pengerjaan', formatDurasi(hasil.durasi_detik)],
      ['Jumlah pelanggaran', (session && session.jumlah_pelanggaran) || 0]
    ]);
    renderNilai(hasil);
    teks($('selesai-pesan'), 'Sesi ujian ini sudah selesai. Jawaban Anda sudah terkirim dan terkunci.');
    tampilkan('tampilan-selesai');
  }

  /* ------------------------------ Ikatan kejadian ------------------------------ */
  function ikat() {
    var tombolMulai = $('tombol-mulai');
    if (tombolMulai) {
      tombolMulai.addEventListener('click', function () {
        if (tombolMulai.disabled) return;
        bukaIdentitas();
      });
    }

    var tombolLanjutkan = $('tombol-lanjutkan');
    if (tombolLanjutkan) {
      tombolLanjutkan.addEventListener('click', function () {
        if (tombolLanjutkan.disabled) return;
        lanjutkanUjian();
      });
    }

    var hapusSesi = $('tombol-hapus-sesi');
    if (hapusSesi) {
      hapusSesi.addEventListener('click', function () {
        hapusIdentitasSesi();
        renderLanjutkan();
      });
    }

    var formIdentitas = $('form-identitas');
    if (formIdentitas) formIdentitas.addEventListener('submit', kirimIdentitas);

    var batalIdentitas = $('tautan-batal-identitas');
    if (batalIdentitas) {
      batalIdentitas.addEventListener('click', function () {
        tampilkan('tampilan-portal');
        muatPortal();
      });
    }

    var tombolMulaiUjian = $('tombol-mulai-ujian');
    if (tombolMulaiUjian) {
      tombolMulaiUjian.addEventListener('click', function () {
        if (tombolMulaiUjian.disabled) return;
        klikMulaiUjian();
      });
    }

    var batalKonfirmasi = $('tautan-batal-konfirmasi');
    if (batalKonfirmasi) {
      batalKonfirmasi.addEventListener('click', function () {
        konfirmasiSementara = null;
        tampilkan('tampilan-portal');
        muatPortal();
      });
    }

    var sebelumnya = $('tombol-sebelumnya');
    if (sebelumnya) {
      sebelumnya.addEventListener('click', function () {
        if (ujian) tampilkanSoal(ujian.indeks - 1);
      });
    }

    var berikutnya = $('tombol-berikutnya');
    if (berikutnya) {
      berikutnya.addEventListener('click', function () {
        if (ujian) tampilkanSoal(ujian.indeks + 1);
      });
    }

    var tandai = $('tombol-tandai');
    if (tandai) tandai.addEventListener('click', toggleTandai);

    var selesai = $('tombol-selesai');
    if (selesai) {
      selesai.addEventListener('click', function () {
        if (selesai.disabled) return;
        bukaDialogSelesai();
      });
    }

    var batalSelesai = $('tombol-batal-selesai');
    if (batalSelesai) batalSelesai.addEventListener('click', tutupDialogSelesai);

    var konfirmasiSelesai = $('tombol-konfirmasi-selesai');
    if (konfirmasiSelesai) {
      konfirmasiSelesai.addEventListener('click', function () {
        if (konfirmasiSelesai.disabled) return;
        kirimUjian(false).catch(function () { /* galat tampil di dialog */ });
      });
    }

    var kirimUlang = $('tombol-kirim-ulang');
    if (kirimUlang) {
      kirimUlang.addEventListener('click', function () {
        periksaKoneksi().then(function () { kirimAntrean(); });
      });
    }

    var tutupGambar = $('tombol-tutup-gambar');
    if (tutupGambar) tutupGambar.addEventListener('click', tutupModalGambar);

    var modalGambar = $('modal-gambar');
    if (modalGambar) {
      modalGambar.addEventListener('click', function (e) {
        if (e.target === modalGambar) tutupModalGambar();
      });
    }

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') tutupModalGambar();
    });

    var selesaiPortal = $('tautan-selesai-portal');
    if (selesaiPortal) {
      selesaiPortal.addEventListener('click', function () {
        tampilkan('tampilan-portal');
        muatPortal();
      });
    }

    var tautanAdmin = $('tautan-masuk-admin');
    if (tautanAdmin) {
      tautanAdmin.addEventListener('click', function () {
        sembunyikanGalatMasuk();
        tampilkan('tampilan-masuk-admin');
      });
    }

    var kembali = $('tautan-kembali-portal');
    if (kembali) {
      kembali.addEventListener('click', function () {
        tampilkan('tampilan-portal');
        muatPortal();
      });
    }

    var form = $('form-masuk-admin');
    if (form) form.addEventListener('submit', kirimMasukAdmin);

    var keluar = $('tombol-keluar');
    if (keluar) keluar.addEventListener('click', keluarAdmin);

    ikatAdmin();
  }

  /* ------------------------------ Mulai ------------------------------ */
  ikat();
  tampilkan('tampilan-portal');
  renderLanjutkan();
  if (tokenSesi()) {
    cobaPulihkanSesi().then(function (pulih) {
      if (!pulih) muatPortal();
    });
  } else {
    muatPortal();
  }

  /* ==========================================================================
   * IRISAN D-3 — Alur admin
   * --------------------------------------------------------------------------
   * Menu: Dasbor, Peserta, Mata Pelajaran, Bank Soal, Konfigurasi Ujian,
   * Hasil Ujian, Pengaturan. Semua aksi admin lewat SATU RPC `api` dengan
   * token JWT dari sessionStorage (lihat apiAdmin). Kunci jawaban HANYA
   * tampil di tampilan admin terautentikasi (CRUD bank soal + rincian
   * hasil) — tidak pernah ke peserta/anon.
   *
   * Aksi RPC yang dipakai irisan ini (lihat deployment/sql/04_rpc.sql):
   *   dashboard, list_subjects/save_subject/delete_subject,
   *   list_questions/save_question/delete_question,
   *   list_participants/save_participant/delete_participant,
   *   list_exams/save_exam/set_exam_active/delete_exam,
   *   list_results/result_detail/grade_essay/publish_results/
   *   list_violations/export_data, get_settings/save_settings,
   *   import_questions/import_participants, portal_status, me.
   *
   * Aturan yang ditegakkan klien (cerminan server di 04_rpc.sql):
   *   - TOKEN_TIDAK_SAH -> token dihapus, kembali ke halaman masuk admin
   *     dengan pesan "Sesi berakhir. Silakan masuk kembali."
   *   - Ubah konfigurasi/aktivasi saat ada sesi berlangsung -> peringatan
   *     + konfirmasi (temuan 5.2: perubahan diam-diam merusak sesi).
   *   - Penilaian uraian terkunci selama hasil terpublikasi (TERKUNCI).
   *   - Ekspor memakai data export_data apa adanya — klien tidak
   *     menghitung ulang nilai.
   * ========================================================================== */

  var adminState = {
    menu: 'dasbor',
    mapel: [],
    ujian: [],
    sesiBerlangsung: 0,
    hasilFilterExamId: null,
    hasilTerakhir: [],
    eksporTerakhir: null
  };

  /* ------------------------------ Panggilan admin ------------------------------ */
  function apiAdmin(aksi, payload) {
    return panggilApi(aksi, payload || {}, tokenSesi())
      .catch(function (err) {
        if (err && err.code === 'TOKEN_TIDAK_SAH') {
          sesiHapus();
          tampilkan('tampilan-masuk-admin');
          var galat = $('galat-masuk');
          if (galat) {
            galat.textContent = 'Sesi berakhir. Silakan masuk kembali.';
            galat.hidden = false;
          }
        }
        throw err;
      });
  }

  function pesanUntukKodeAdmin(kode, pesanAsli) {
    switch (kode) {
      case 'TERPAKAI':
        return 'Data masih dipakai dan tidak dapat dihapus.';
      case 'KODE_SUDAH_DIPAKAI':
        return 'Kode mata pelajaran sudah dipakai.';
      case 'NOMOR_SUDAH_DIPAKAI':
        return 'Nomor peserta sudah dipakai.';
      case 'NILAI_MELEBIHI_BOBOT':
        return 'Nilai uraian melebihi bobot soal.';
      case 'NILAI_TIDAK_SAH':
        return 'Nilai uraian tidak sah.';
      case 'TERKUNCI':
        return 'Hasil sudah dipublikasikan; penilaian terkunci.';
      case 'SESI_BERLANGSUNG':
        return 'Sesi ujian masih berlangsung.';
      case 'BUKAN_URAIAN':
        return 'Soal ini bukan soal uraian.';
      case 'JAWABAN_KOSONG':
        return 'Jawaban uraian kosong.';
      case 'MAPEL_TIDAK_DITEMUKAN':
        return 'Mata pelajaran tidak ditemukan.';
      case 'UJIAN_TIDAK_DITEMUKAN':
        return 'Ujian tidak ditemukan.';
      case 'SOAL_TIDAK_DITEMUKAN':
        return 'Soal tidak ditemukan.';
      case 'SESI_TIDAK_DITEMUKAN':
        return 'Sesi ujian tidak ditemukan.';
      case 'DATA_TIDAK_DITEMUKAN':
        return 'Data tidak ditemukan.';
      case 'DATA_TIDAK_LENGKAP':
        return 'Data wajib diisi belum lengkap.';
      case 'TIPE_TIDAK_VALID':
        return 'Tipe soal tidak dikenal.';
      case 'NOMOR_TIDAK_VALID':
        return 'Nomor soal harus 1 sampai 999.';
      case 'KUNCI_DILARANG':
        return 'Kunci pengaturan itu tidak diizinkan.';
      case 'TOKEN_TIDAK_SAH':
        return 'Sesi berakhir. Silakan masuk kembali.';
      case 'JARINGAN':
      case 'KESALAHAN_SERVER':
        return 'Tidak dapat terhubung ke server. Coba lagi.';
      default:
        if (kode && kode.indexOf('HTTP_') === 0) {
          return 'Tidak dapat terhubung ke server. Coba lagi.';
        }
        return pesanAsli || 'Tidak dapat terhubung ke server. Coba lagi.';
    }
  }

  /* ------------------------------ Pembantu tampilan admin ------------------------------ */
  function aturPesanAdmin(el, pesan, galat) {
    if (!el) return;
    el.textContent = pesan || '';
    el.className = galat ? 'galat' : 'teks-redup';
  }

  function tampilMenuAdmin(menu) {
    adminState.menu = menu;
    var tombol = document.querySelectorAll('.admin-nav-tombol');
    for (var i = 0; i < tombol.length; i++) {
      tombol[i].classList.toggle('aktif', tombol[i].getAttribute('data-menu') === menu);
    }
    var panel = {
      dasbor: 'panel-dasbor', peserta: 'panel-peserta', mapel: 'panel-mapel',
      soal: 'panel-soal', ujian: 'panel-ujian', hasil: 'panel-hasil',
      pengaturan: 'panel-pengaturan'
    };
    Object.keys(panel).forEach(function (kunci) {
      var el = $(panel[kunci]);
      if (el) el.hidden = (kunci !== menu);
    });
    if (menu === 'dasbor') muatDasborAdmin();
    else if (menu === 'peserta') muatPeserta();
    else if (menu === 'mapel') muatMapel();
    else if (menu === 'soal') muatSoalAdmin();
    else if (menu === 'ujian') muatUjianAdmin();
    else if (menu === 'hasil') muatHasilAdmin();
    else if (menu === 'pengaturan') muatPengaturan();
  }

  /* Tabel: kepala = [teks], baris = [[string | Node, ...]]. Data server
     selalu lewat textContent / createElement — tidak ada innerHTML data. */
  function buatTabel(kepala, baris) {
    var tabel = document.createElement('table');
    tabel.className = 'tabel-admin';
    var thead = document.createElement('thead');
    var trH = document.createElement('tr');
    kepala.forEach(function (h) {
      var th = document.createElement('th');
      th.textContent = h;
      trH.appendChild(th);
    });
    thead.appendChild(trH);
    tabel.appendChild(thead);
    var tbody = document.createElement('tbody');
    baris.forEach(function (sel) {
      var tr = document.createElement('tr');
      sel.forEach(function (isi) {
        var td = document.createElement('td');
        if (isi && isi.nodeType) td.appendChild(isi);
        else td.textContent = (isi == null ? '—' : String(isi));
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    });
    tabel.appendChild(tbody);
    return tabel;
  }

  function tombolAksi(label, fn, kelasTambahan) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'tombol-kecil' + (kelasTambahan ? ' ' + kelasTambahan : '');
    b.textContent = label;
    b.addEventListener('click', fn);
    return b;
  }

  function selTombol() {
    var wadah = document.createElement('span');
    wadah.className = 'sel-aksi';
    for (var i = 0; i < arguments.length; i++) wadah.appendChild(arguments[i]);
    return wadah;
  }

  function isiWadah(el, nodeAtauTeks) {
    if (!el) return;
    el.innerHTML = '';
    if (nodeAtauTeks == null) return;
    if (typeof nodeAtauTeks === 'string') {
      var p = document.createElement('p');
      p.className = 'teks-redup';
      p.textContent = nodeAtauTeks;
      el.appendChild(p);
    } else {
      el.appendChild(nodeAtauTeks);
    }
  }

  function yaTidak(nilai) { return nilai ? 'Ya' : 'Tidak'; }

  function formatSkor(skor) {
    if (skor == null) return '—';
    return String(skor);
  }

  /* Status satu baris rekap (murni, untuk uji unit + ekspor). */
  function statusHasil(baris) {
    return baris && baris.menunggu_uraian ? 'Menunggu penilaian uraian' : 'Final';
  }

  /* Boleh menilai uraian? Terkunci selama hasil terpublikasi (murni). */
  function bolehNilaiUraian(published) { return !published; }

  /* ------------------------------ Modal admin ------------------------------ */
  function bukaModalAdmin(judul) {
    teks($('modal-admin-judul'), judul);
    var isi = $('modal-admin-isi');
    if (isi) isi.innerHTML = '';
    var galat = $('modal-admin-galat');
    if (galat) { galat.textContent = ''; galat.hidden = true; }
    var m = $('modal-admin');
    if (m) m.hidden = false;
  }

  function tutupModalAdmin() {
    var m = $('modal-admin');
    if (m) m.hidden = true;
  }

  function tampilGalatModal(pesan) {
    var el = $('modal-admin-galat');
    if (!el) return;
    el.textContent = pesan;
    el.hidden = false;
  }

  function kolomForm(labelTeks, inputEl) {
    var wadah = document.createElement('div');
    wadah.className = 'kolom-form';
    var label = document.createElement('label');
    label.textContent = labelTeks;
    if (inputEl.id) label.setAttribute('for', inputEl.id);
    wadah.appendChild(label);
    wadah.appendChild(inputEl);
    return wadah;
  }

  function buatInput(id, tipe, nilai, placeholder) {
    var input = document.createElement('input');
    input.id = id;
    input.type = tipe;
    if (nilai != null) input.value = String(nilai);
    if (placeholder) input.placeholder = placeholder;
    return input;
  }

  function buatSelect(id, opsi, nilaiTerpilih) {
    var pilih = document.createElement('select');
    pilih.id = id;
    pilih.className = 'input-pilih';
    opsi.forEach(function (o) {
      var opt = document.createElement('option');
      opt.value = o.nilai;
      opt.textContent = o.teks;
      if (String(o.nilai) === String(nilaiTerpilih)) opt.selected = true;
      pilih.appendChild(opt);
    });
    return pilih;
  }

  function buatCheckbox(id, labelTeks, dicentang) {
    var wadah = document.createElement('label');
    wadah.className = 'label-centang';
    var input = document.createElement('input');
    input.id = id;
    input.type = 'checkbox';
    input.checked = !!dicentang;
    wadah.appendChild(input);
    var span = document.createElement('span');
    span.textContent = labelTeks;
    wadah.appendChild(span);
    return wadah;
  }

  function nilaiInput(id) {
    var el = $(id);
    return el ? el.value : '';
  }

  function centangInput(id) {
    var el = $(id);
    return el ? !!el.checked : false;
  }

  /* ------------------------------ Dasbor ------------------------------ */
  function muatDasborAdmin() {
    var pesan = $('dasbor-pesan');
    aturPesanAdmin(pesan, 'Memuat data dasbor…', false);
    apiAdmin('dashboard', {})
      .then(function (data) {
        adminState.sesiBerlangsung = (data.hitungan && data.hitungan.sesiBerlangsung) || 0;
        aturPesanAdmin(pesan, '', false);
        var stat = $('dasbor-statistik');
        if (stat) {
          stat.innerHTML = '';
          var h = data.hitungan || {};
          var kartu = [
            ['Peserta', h.siswa], ['Mata pelajaran', h.mapel],
            ['Soal', h.soal], ['Ujian', h.ujian],
            ['Sesi berlangsung', h.sesiBerlangsung],
            ['Sesi selesai', h.sesiSelesai],
            ['Hasil menunggu uraian', h.hasilMenungguUraian]
          ];
          kartu.forEach(function (k) {
            var div = document.createElement('div');
            div.className = 'stat-kartu';
            var angka = document.createElement('strong');
            angka.textContent = (k[1] == null ? '—' : String(k[1]));
            var label = document.createElement('span');
            label.textContent = k[0];
            div.appendChild(angka);
            div.appendChild(label);
            stat.appendChild(div);
          });
        }
        var ujianEl = $('dasbor-ujian-aktif');
        if (ujianEl) {
          ujianEl.innerHTML = '';
          var judul = document.createElement('h3');
          judul.textContent = 'Ujian aktif';
          ujianEl.appendChild(judul);
          var daftarAktifDasbor = daftarUjianAktif(data);
          if (daftarAktifDasbor.length) {
            daftarAktifDasbor.forEach(function (ujianAktif) {
              var dl = document.createElement('dl');
              dl.className = 'daftar-ujian';
              [
                ['Ujian', ujianAktif.nama],
                ['Mata pelajaran', ujianAktif.nama_mapel || '—'],
                ['Sesi', ujianAktif.nama_sesi || '—'],
                ['Mode', ujianLatihan(ujianAktif) ? 'Latihan' : 'Ujian resmi'],
                ['Tanggal', ujianLatihan(ujianAktif) ? 'Kapan saja' : (formatTanggal(ujianAktif.tanggal) || '—')],
                ['Durasi', durasiTampil(ujianAktif)]
              ].forEach(function (pasangan) {
                var dt = document.createElement('dt');
                dt.textContent = pasangan[0];
                var dd = document.createElement('dd');
                dd.textContent = String(pasangan[1]);
                dl.appendChild(dt);
                dl.appendChild(dd);
              });
              ujianEl.appendChild(dl);
            });
          } else {
            var p = document.createElement('p');
            p.className = 'teks-redup';
            p.textContent = 'Belum ada ujian yang diaktifkan.';
            ujianEl.appendChild(p);
          }
        }
        renderPelanggaranDasbor(data.pelanggaran || {});
        return apiAdmin('list_violations', { limit: 100 });
      })
      .then(function (data) {
        renderDaftarPelanggaran(data.pelanggaran || []);
      })
      .catch(function (err) {
        aturPesanAdmin(pesan, pesanUntukKodeAdmin(err && err.code, err && err.message), true);
      });
  }

  function renderPelanggaranDasbor(pelanggaran) {
    var wadah = $('dasbor-pelanggaran');
    if (!wadah) return;
    wadah.innerHTML = '';
    var ringkas = document.createElement('p');
    ringkas.textContent = 'Total pelanggaran: ' + (pelanggaran.total || 0) + ' kejadian.';
    wadah.appendChild(ringkas);
    var perPeserta = pelanggaran.perPeserta || [];
    if (perPeserta.length) {
      var baris = perPeserta.map(function (r) {
        return [r.nama, r.nomor_peserta, r.jumlah];
      });
      wadah.appendChild(buatTabel(['Nama', 'Nomor peserta', 'Jumlah'], baris));
    } else {
      var p = document.createElement('p');
      p.className = 'teks-redup';
      p.textContent = 'Belum ada pelanggaran yang dicatat.';
      wadah.appendChild(p);
    }
    if (pelanggaran.terakhir) {
      var t = document.createElement('p');
      t.className = 'teks-kecil';
      t.textContent = 'Kejadian terakhir: ' + (pelanggaran.terakhir.keterangan || pelanggaran.terakhir.jenis || '—') +
        ' — ' + formatJam(pelanggaran.terakhir.created_at);
      wadah.appendChild(t);
    }
  }

  function renderDaftarPelanggaran(daftar) {
    var wadah = $('dasbor-pelanggaran');
    if (!wadah) return;
    var judul = document.createElement('h3');
    judul.textContent = 'Daftar kejadian';
    wadah.appendChild(judul);
    if (!daftar.length) {
      var p = document.createElement('p');
      p.className = 'teks-redup';
      p.textContent = 'Belum ada kejadian pelanggaran.';
      wadah.appendChild(p);
      return;
    }
    var baris = daftar.map(function (v) {
      return [
        formatJam(v.created_at),
        v.nama ? v.nama + ' (' + (v.nomor_peserta || '') + ')' : '—',
        v.jenis || '—',
        v.keterangan || '—'
      ];
    });
    wadah.appendChild(buatTabel(['Waktu', 'Peserta', 'Jenis', 'Keterangan'], baris));
  }

  /* ------------------------------ Peserta ------------------------------ */
  function muatPeserta() {
    var pesan = $('peserta-pesan');
    aturPesanAdmin(pesan, 'Memuat daftar peserta…', false);
    apiAdmin('list_participants', {})
      .then(function (data) {
        var daftar = data.participants || [];
        aturPesanAdmin(pesan, daftar.length ? '' : 'Belum ada peserta.', false);
        var baris = daftar.map(function (p) {
          return [
            p.nomor_peserta, p.nama, p.kelas || '—',
            p.kelompok_sesi || '—', yaTidak(p.aktif),
            selTombol(
              tombolAksi('Ubah', function () { bukaFormPeserta(p); }),
              tombolAksi('Hapus', function () { hapusPeserta(p); }, 'tombol-bahaya')
            )
          ];
        });
        isiWadah($('daftar-peserta'),
          daftar.length ? buatTabel(['Nomor', 'Nama', 'Kelas', 'Kelompok sesi', 'Aktif', 'Aksi'], baris) : null);
      })
      .catch(function (err) {
        aturPesanAdmin(pesan, pesanUntukKodeAdmin(err && err.code, err && err.message), true);
      });
  }

  function bukaFormPeserta(p) {
    bukaModalAdmin(p ? 'Ubah Peserta' : 'Tambah Peserta');
    var isi = $('modal-admin-isi');
    isi.appendChild(kolomForm('Nomor peserta', buatInput('f-peserta-nomor', 'text', p ? p.nomor_peserta : '', 'Contoh: TKA-001')));
    isi.appendChild(kolomForm('Nama lengkap', buatInput('f-peserta-nama', 'text', p ? p.nama : '', 'Nama lengkap peserta')));
    isi.appendChild(kolomForm('Kelas', buatInput('f-peserta-kelas', 'text', p ? p.kelas : '', 'Contoh: 6')));
    isi.appendChild(kolomForm('Kelompok sesi', buatInput('f-peserta-kelompok', 'text', p ? p.kelompok_sesi : '', 'Contoh: Sesi 1')));
    isi.appendChild(buatCheckbox('f-peserta-aktif', 'Aktif', p ? p.aktif : true));
    var simpan = document.createElement('button');
    simpan.type = 'button';
    simpan.className = 'tombol-utama tombol-penuh';
    simpan.textContent = 'Simpan';
    simpan.addEventListener('click', function () {
      var payload = {
        nomor_peserta: nilaiInput('f-peserta-nomor').trim(),
        nama: nilaiInput('f-peserta-nama').trim(),
        kelas: nilaiInput('f-peserta-kelas').trim(),
        kelompok_sesi: nilaiInput('f-peserta-kelompok').trim(),
        aktif: centangInput('f-peserta-aktif')
      };
      if (p) payload.id = p.id;
      if (!payload.nomor_peserta || !payload.nama) {
        tampilGalatModal('Nomor peserta dan nama wajib diisi.');
        return;
      }
      simpan.disabled = true;
      apiAdmin('save_participant', payload)
        .then(function () {
          tutupModalAdmin();
          tampilToast('Peserta disimpan.');
          muatPeserta();
        })
        .catch(function (err) {
          tampilGalatModal(pesanUntukKodeAdmin(err && err.code, err && err.message));
          simpan.disabled = false;
        });
    });
    isi.appendChild(simpan);
  }

  function hapusPeserta(p) {
    if (!window.confirm('Hapus peserta ' + p.nama + ' (' + p.nomor_peserta + ')?')) return;
    apiAdmin('delete_participant', { id: p.id })
      .then(function () {
        tampilToast('Peserta dihapus.');
        muatPeserta();
      })
      .catch(function (err) {
        aturPesanAdmin($('peserta-pesan'), pesanUntukKodeAdmin(err && err.code, err && err.message), true);
      });
  }

  function imporPesertaDariBerkas(berkas) {
    var hasilEl = $('impor-peserta-hasil');
    if (!berkas) return;
    var pembaca = new FileReader();
    pembaca.onload = function () {
      var data;
      try {
        data = JSON.parse(pembaca.result);
      } catch (e) {
        if (hasilEl) hasilEl.textContent = 'Berkas bukan JSON yang sah.';
        return;
      }
      if (!Array.isArray(data)) {
        if (hasilEl) hasilEl.textContent = 'Isi berkas harus berupa array [{nomor_peserta, nama, kelas, kelompok_sesi}].';
        return;
      }
      apiAdmin('import_participants', { peserta: data })
        .then(function (r) {
          tampilHasilImpor(hasilEl, r);
          muatPeserta();
        })
        .catch(function (err) {
          if (hasilEl) hasilEl.textContent = pesanUntukKodeAdmin(err && err.code, err && err.message);
        });
    };
    pembaca.readAsText(berkas);
  }

  function tampilHasilImpor(el, r) {
    if (!el) return;
    var teksHasil = 'Ditambah ' + (r.ditambah || 0) + ', diperbarui ' + (r.diperbarui || 0) +
      ', gagal ' + (r.gagal || 0) + '.';
    if (r.errors && r.errors.length) {
      teksHasil += ' Gagal: ' + r.errors.map(function (e) {
        return (e.nomor_peserta || e.nomor || '?') + ' — ' + (e.kesalahan || 'gagal');
      }).join('; ');
    }
    el.textContent = teksHasil;
  }

  /* ------------------------------ Mata pelajaran ------------------------------ */
  function muatMapel() {
    var pesan = $('mapel-pesan');
    aturPesanAdmin(pesan, 'Memuat daftar mata pelajaran…', false);
    apiAdmin('list_subjects', {})
      .then(function (data) {
        adminState.mapel = data.subjects || [];
        aturPesanAdmin(pesan, adminState.mapel.length ? '' : 'Belum ada mata pelajaran.', false);
        var baris = adminState.mapel.map(function (s) {
          return [
            s.kode, s.nama, s.jumlah_soal != null ? s.jumlah_soal : '—',
            yaTidak(s.aktif),
            selTombol(
              tombolAksi('Ubah', function () { bukaFormMapel(s); }),
              tombolAksi('Hapus', function () { hapusMapel(s); }, 'tombol-bahaya')
            )
          ];
        });
        isiWadah($('daftar-mapel'),
          adminState.mapel.length ? buatTabel(['Kode', 'Nama', 'Jumlah soal', 'Aktif', 'Aksi'], baris) : null);
      })
      .catch(function (err) {
        aturPesanAdmin(pesan, pesanUntukKodeAdmin(err && err.code, err && err.message), true);
      });
  }

  function bukaFormMapel(s) {
    bukaModalAdmin(s ? 'Ubah Mata Pelajaran' : 'Tambah Mata Pelajaran');
    var isi = $('modal-admin-isi');
    isi.appendChild(kolomForm('Kode (unik)', buatInput('f-mapel-kode', 'text', s ? s.kode : '', 'Contoh: BIN')));
    isi.appendChild(kolomForm('Nama', buatInput('f-mapel-nama', 'text', s ? s.nama : '', 'Contoh: Bahasa Indonesia')));
    isi.appendChild(buatCheckbox('f-mapel-aktif', 'Aktif', s ? s.aktif : true));
    var simpan = document.createElement('button');
    simpan.type = 'button';
    simpan.className = 'tombol-utama tombol-penuh';
    simpan.textContent = 'Simpan';
    simpan.addEventListener('click', function () {
      var payload = {
        kode: nilaiInput('f-mapel-kode').trim(),
        nama: nilaiInput('f-mapel-nama').trim(),
        aktif: centangInput('f-mapel-aktif')
      };
      if (s) payload.id = s.id;
      if (!payload.kode || !payload.nama) {
        tampilGalatModal('Kode dan nama mata pelajaran wajib diisi.');
        return;
      }
      simpan.disabled = true;
      apiAdmin('save_subject', payload)
        .then(function () {
          tutupModalAdmin();
          tampilToast('Mata pelajaran disimpan.');
          muatMapel();
        })
        .catch(function (err) {
          tampilGalatModal(pesanUntukKodeAdmin(err && err.code, err && err.message));
          simpan.disabled = false;
        });
    });
    isi.appendChild(simpan);
  }

  function hapusMapel(s) {
    if (!window.confirm('Hapus mata pelajaran ' + s.nama + ' (' + s.kode + ')?')) return;
    apiAdmin('delete_subject', { id: s.id })
      .then(function () {
        tampilToast('Mata pelajaran dihapus.');
        muatMapel();
      })
      .catch(function (err) {
        aturPesanAdmin($('mapel-pesan'), pesanUntukKodeAdmin(err && err.code, err && err.message), true);
      });
  }

  function pastikanMapel() {
    if (adminState.mapel.length) return Promise.resolve(adminState.mapel);
    return apiAdmin('list_subjects', {}).then(function (data) {
      adminState.mapel = data.subjects || [];
      return adminState.mapel;
    });
  }

  /* ------------------------------ Bank soal ------------------------------ */
  function muatSoalAdmin() {
    pastikanMapel()
      .then(function (mapel) {
        var pilih = $('soal-mapel');
        if (pilih) {
          pilih.innerHTML = '';
          if (!mapel.length) {
            var opt = document.createElement('option');
            opt.value = '';
            opt.textContent = 'Belum ada mata pelajaran — tambahkan dulu di menu Mata Pelajaran';
            pilih.appendChild(opt);
          }
          mapel.forEach(function (s) {
            var o = document.createElement('option');
            o.value = s.id;
            o.textContent = s.nama + ' (' + s.kode + ')';
            pilih.appendChild(o);
          });
        }
        muatDaftarSoal();
      })
      .catch(function (err) {
        aturPesanAdmin($('soal-pesan'), pesanUntukKodeAdmin(err && err.code, err && err.message), true);
      });
  }

  function muatDaftarSoal() {
    var pilih = $('soal-mapel');
    var subjectId = pilih ? pilih.value : '';
    var pesan = $('soal-pesan');
    if (!subjectId) {
      aturPesanAdmin(pesan, 'Pilih mata pelajaran untuk melihat bank soalnya.', false);
      isiWadah($('daftar-soal'), null);
      return;
    }
    aturPesanAdmin(pesan, 'Memuat daftar soal…', false);
    apiAdmin('list_questions', { subject_id: parseInt(subjectId, 10) })
      .then(function (data) {
        var daftar = data.questions || [];
        aturPesanAdmin(pesan, daftar.length ? '' : 'Belum ada soal untuk mata pelajaran ini.', false);
        var baris = daftar.map(function (q) {
          return [
            q.nomor, q.tipe,
            (q.pertanyaan || '').length > 120 ? q.pertanyaan.slice(0, 120) + '…' : (q.pertanyaan || ''),
            kunciTampilan(q),
            q.bobot != null ? q.bobot : '—',
            q.gambar_blob_key || '—',
            yaTidak(q.aktif),
            selTombol(
              tombolAksi('Ubah', function () { bukaFormSoal(q); }),
              tombolAksi('Hapus', function () { hapusSoal(q); }, 'tombol-bahaya')
            )
          ];
        });
        isiWadah($('daftar-soal'),
          daftar.length ? buatTabel(['No.', 'Tipe', 'Pertanyaan', 'Kunci', 'Bobot', 'Gambar', 'Aktif', 'Aksi'], baris) : null);
      })
      .catch(function (err) {
        aturPesanAdmin(pesan, pesanUntukKodeAdmin(err && err.code, err && err.message), true);
      });
  }

  /* Kunci jawaban untuk tampilan admin saja (murni). */
  function kunciTampilan(q) {
    if (!q || !q.kunci) return '—';
    if (q.tipe === 'isian') {
      return (q.kunci.teks && q.kunci.teks.length) ? q.kunci.teks.join(', ') : '—';
    }
    if (q.tipe === 'pg' || q.tipe === 'pg_kompleks') {
      return (q.kunci.pilihan && q.kunci.pilihan.length) ? q.kunci.pilihan.join(', ') : '—';
    }
    return '—';
  }

  function bukaFormSoal(q) {
    var pilihMapel = $('soal-mapel');
    var subjectId = pilihMapel ? parseInt(pilihMapel.value, 10) : null;
    if (!subjectId) {
      tampilToast('Pilih mata pelajaran dulu.');
      return;
    }
    bukaModalAdmin(q ? 'Ubah Soal nomor ' + q.nomor : 'Tambah Soal');
    var isi = $('modal-admin-isi');
    isi.appendChild(kolomForm('Nomor soal', buatInput('f-soal-nomor', 'number', q ? q.nomor : '', '1')));
    var tipeSelect = buatSelect('f-soal-tipe', [
      { nilai: 'pg', teks: 'Pilihan ganda' },
      { nilai: 'pg_kompleks', teks: 'Pilihan ganda kompleks' },
      { nilai: 'isian', teks: 'Isian singkat' },
      { nilai: 'uraian', teks: 'Uraian' }
    ], q ? q.tipe : 'pg');
    isi.appendChild(kolomForm('Tipe soal', tipeSelect));
    var area = document.createElement('textarea');
    area.id = 'f-soal-pertanyaan';
    area.className = 'input-jawaban';
    area.rows = 4;
    area.value = q ? q.pertanyaan : '';
    area.placeholder = 'Tulis pertanyaan soal';
    isi.appendChild(kolomForm('Pertanyaan', area));
    isi.appendChild(kolomForm('Gambar (nama berkas, contoh: mtk-01.png)', buatInput('f-soal-gambar', 'text', q ? q.gambar_blob_key : '', 'Kosong bila tanpa gambar')));
    isi.appendChild(kolomForm('Kategori', buatInput('f-soal-kategori', 'text', q ? q.kategori : '', '')));
    isi.appendChild(kolomForm('Bobot', buatInput('f-soal-bobot', 'number', q ? q.bobot : 1, '1')));
    isi.appendChild(buatCheckbox('f-soal-aktif', 'Aktif', q ? q.aktif : true));
    var wadahKunci = document.createElement('div');
    wadahKunci.id = 'f-soal-kunci-wadah';
    isi.appendChild(wadahKunci);

    var pilihanAwal = (q && q.pilihan) ? q.pilihan : [];
    function renderKunci() {
      var tipe = nilaiInput('f-soal-tipe');
      wadahKunci.innerHTML = '';
      if (tipe === 'pg' || tipe === 'pg_kompleks') {
        var judul = document.createElement('p');
        judul.className = 'teks-redup teks-kecil';
        judul.textContent = tipe === 'pg'
          ? 'Pilihan jawaban — centang satu kunci jawaban yang benar.'
          : 'Pilihan jawaban — centang semua kunci jawaban yang benar.';
        wadahKunci.appendChild(judul);
        ['A', 'B', 'C', 'D', 'E'].forEach(function (huruf) {
          var lama = null;
          pilihanAwal.forEach(function (p) { if (p.label === huruf) lama = p; });
          var kunciLama = q ? kunciTampilan(q) : '—';
          var dicentang = kunciLama !== '—' && kunciLama.split(', ').indexOf(huruf) !== -1;
          var baris = document.createElement('div');
          baris.className = 'baris-pilihan';
          var centang = document.createElement('input');
          centang.type = 'checkbox';
          centang.id = 'f-soal-kunci-' + huruf;
          centang.checked = dicentang;
          centang.setAttribute('aria-label', 'Kunci ' + huruf);
          var hurufEl = document.createElement('span');
          hurufEl.className = 'pilihan-huruf';
          hurufEl.textContent = huruf;
          var teksInput = document.createElement('input');
          teksInput.type = 'text';
          teksInput.id = 'f-soal-pilihan-' + huruf;
          teksInput.value = lama ? lama.teks : '';
          teksInput.placeholder = 'Teks pilihan ' + huruf;
          baris.appendChild(centang);
          baris.appendChild(hurufEl);
          baris.appendChild(teksInput);
          wadahKunci.appendChild(baris);
        });
      } else if (tipe === 'isian') {
        var kunciIsian = (q && q.kunci && q.kunci.teks) ? q.kunci.teks.join('\n') : '';
        var areaKunci = document.createElement('textarea');
        areaKunci.id = 'f-soal-kunci-teks';
        areaKunci.className = 'input-jawaban';
        areaKunci.rows = 3;
        areaKunci.value = kunciIsian;
        areaKunci.placeholder = 'Jawaban benar (satu per baris)';
        wadahKunci.appendChild(kolomForm('Kunci jawaban isian', areaKunci));
      } else {
        var p = document.createElement('p');
        p.className = 'teks-redup teks-kecil';
        p.textContent = 'Soal uraian tidak memakai kunci — dinilai manual oleh admin di menu Hasil Ujian.';
        wadahKunci.appendChild(p);
      }
    }
    renderKunci();
    tipeSelect.addEventListener('change', renderKunci);

    var simpan = document.createElement('button');
    simpan.type = 'button';
    simpan.className = 'tombol-utama tombol-penuh';
    simpan.textContent = 'Simpan';
    simpan.addEventListener('click', function () {
      var tipe = nilaiInput('f-soal-tipe');
      var nomor = parseInt(nilaiInput('f-soal-nomor'), 10);
      var bobot = parseFloat(nilaiInput('f-soal-bobot'));
      var pertanyaan = nilaiInput('f-soal-pertanyaan').trim();
      if (!nomor || nomor < 1 || nomor > 999) {
        tampilGalatModal('Nomor soal harus 1 sampai 999.');
        return;
      }
      if (!pertanyaan) {
        tampilGalatModal('Pertanyaan wajib diisi.');
        return;
      }
      if (isNaN(bobot) || bobot <= 0) {
        tampilGalatModal('Bobot harus angka lebih dari 0.');
        return;
      }
      var payload = {
        subject_id: subjectId,
        nomor: nomor,
        tipe: tipe,
        pertanyaan: pertanyaan,
        gambar_blob_key: nilaiInput('f-soal-gambar').trim(),
        kategori: nilaiInput('f-soal-kategori').trim(),
        bobot: bobot,
        aktif: centangInput('f-soal-aktif')
      };
      if (q) payload.id = q.id;
      if (tipe === 'pg' || tipe === 'pg_kompleks') {
        var pilihan = [];
        var kunciPilihan = [];
        ['A', 'B', 'C', 'D', 'E'].forEach(function (huruf, idx) {
          var teksOpt = nilaiInput('f-soal-pilihan-' + huruf).trim();
          if (teksOpt) {
            pilihan.push({ label: huruf, teks: teksOpt, urutan: idx });
          }
          var centangEl = $('f-soal-kunci-' + huruf);
          if (centangEl && centangEl.checked) kunciPilihan.push(huruf);
        });
        if (!pilihan.length) {
          tampilGalatModal('Isi sedikitnya satu pilihan jawaban.');
          return;
        }
        if (!kunciPilihan.length) {
          tampilGalatModal('Centang sedikitnya satu kunci jawaban.');
          return;
        }
        payload.pilihan = pilihan;
        payload.kunciPilihan = kunciPilihan;
      } else if (tipe === 'isian') {
        var kunciTeks = nilaiInput('f-soal-kunci-teks').split('\n')
          .map(function (s) { return s.trim(); })
          .filter(function (s) { return s !== ''; });
        if (!kunciTeks.length) {
          tampilGalatModal('Isi sedikitnya satu kunci jawaban isian.');
          return;
        }
        payload.pilihan = [];
        payload.kunciTeks = kunciTeks;
      } else {
        payload.pilihan = [];
        payload.kunciPilihan = [];
      }
      simpan.disabled = true;
      apiAdmin('save_question', payload)
        .then(function () {
          tutupModalAdmin();
          tampilToast('Soal disimpan.');
          muatDaftarSoal();
        })
        .catch(function (err) {
          tampilGalatModal(pesanUntukKodeAdmin(err && err.code, err && err.message));
          simpan.disabled = false;
        });
    });
    isi.appendChild(simpan);
  }

  function hapusSoal(q) {
    if (!window.confirm('Hapus soal nomor ' + q.nomor + '?')) return;
    apiAdmin('delete_question', { id: q.id })
      .then(function () {
        tampilToast('Soal dihapus.');
        muatDaftarSoal();
      })
      .catch(function (err) {
        aturPesanAdmin($('soal-pesan'), pesanUntukKodeAdmin(err && err.code, err && err.message), true);
      });
  }

  function imporSoalDariBerkas(berkas) {
    var hasilEl = $('impor-soal-hasil');
    var pilih = $('soal-mapel');
    var subjectId = pilih ? pilih.value : '';
    if (!subjectId) {
      if (hasilEl) hasilEl.textContent = 'Pilih mata pelajaran dulu sebelum mengimpor.';
      return;
    }
    var mapel = null;
    adminState.mapel.forEach(function (s) {
      if (String(s.id) === String(subjectId)) mapel = s;
    });
    if (!mapel) {
      if (hasilEl) hasilEl.textContent = 'Mata pelajaran tidak ditemukan.';
      return;
    }
    if (!berkas) return;
    var pembaca = new FileReader();
    pembaca.onload = function () {
      var data;
      try {
        data = JSON.parse(pembaca.result);
      } catch (e) {
        if (hasilEl) hasilEl.textContent = 'Berkas bukan JSON yang sah.';
        return;
      }
      var soal = data && Array.isArray(data.soal) ? data.soal : null;
      if (!soal) {
        if (hasilEl) hasilEl.textContent = 'Berkas harus berisi objek dengan array "soal" (format *-IMPOR.json).';
        return;
      }
      apiAdmin('import_questions', { subject_kode: mapel.kode, soal: soal })
        .then(function (r) {
          tampilHasilImpor(hasilEl, r);
          muatDaftarSoal();
        })
        .catch(function (err) {
          if (hasilEl) hasilEl.textContent = pesanUntukKodeAdmin(err && err.code, err && err.message);
        });
    };
    pembaca.readAsText(berkas);
  }

  /* ------------------------------ Konfigurasi ujian ------------------------------ */
  function muatUjianAdmin() {
    var pesan = $('ujian-pesan');
    aturPesanAdmin(pesan, 'Memuat daftar ujian…', false);
    apiAdmin('list_exams', {})
      .then(function (data) {
        adminState.ujian = data.exams || [];
        aturPesanAdmin(pesan, adminState.ujian.length ? '' : 'Belum ada ujian.', false);
        var baris = adminState.ujian.map(function (e) {
          var aktifBtn = e.aktif
            ? tombolAksi('Nonaktifkan', function () { ubahAktifUjian(e, false); })
            : tombolAksi('Aktifkan', function () { ubahAktifUjian(e, true); });
          return [
            e.nama + (e.mode_latihan ? ' (Latihan)' : ''), e.nama_mapel || '—', e.nama_sesi || '—',
            e.mode_latihan ? 'Kapan saja' : (formatTanggal(e.tanggal) || '—'),
            (e.waktu_mulai || '') + ' – ' + (e.waktu_selesai || ''),
            e.mode_latihan ? 'Tanpa batas' : (e.durasi_menit != null ? e.durasi_menit + ' mnt' : '—'),
            e.jumlah_soal != null ? e.jumlah_soal : '—',
            e.token || '—',
            yaTidak(e.aktif),
            selTombol(
              tombolAksi('Ubah', function () { bukaFormUjian(e); }),
              aktifBtn,
              tombolAksi('Hapus', function () { hapusUjian(e); }, 'tombol-bahaya')
            )
          ];
        });
        isiWadah($('daftar-ujian-admin'),
          adminState.ujian.length
            ? buatTabel(['Nama', 'Mapel', 'Sesi', 'Tanggal', 'Waktu', 'Durasi', 'Soal', 'Token', 'Aktif', 'Aksi'], baris)
            : null);
      })
      .catch(function (err) {
        aturPesanAdmin(pesan, pesanUntukKodeAdmin(err && err.code, err && err.message), true);
      });
  }

  /* Peringatan jujur temuan 5.2: perubahan saat sesi berlangsung. */
  function peringatanSesiBerlangsung() {
    if (adminState.sesiBerlangsung > 0) {
      return window.confirm('Ada sesi sedang berlangsung (' + adminState.sesiBerlangsung +
        ' sesi) — perubahan dapat memengaruhi sesi itu. Lanjutkan?');
    }
    return true;
  }

  function ubahAktifUjian(e, aktif) {
    if (aktif && !peringatanSesiBerlangsung()) return;
    apiAdmin('set_exam_active', { id: e.id, aktif: aktif })
      .then(function () {
        tampilToast(aktif ? 'Ujian diaktifkan.' : 'Ujian dinonaktifkan.');
        muatUjianAdmin();
        muatPortal();
      })
      .catch(function (err) {
        aturPesanAdmin($('ujian-pesan'), pesanUntukKodeAdmin(err && err.code, err && err.message), true);
      });
  }

  function bukaFormUjian(e) {
    bukaModalAdmin(e ? 'Ubah Ujian' : 'Tambah Ujian');
    var isi = $('modal-admin-isi');
    isi.appendChild(kolomForm('Nama ujian', buatInput('f-ujian-nama', 'text', e ? e.nama : '', 'Contoh: TKA Kelas 6 — Sesi 1')));
    var opsiMapel = adminState.mapel.map(function (s) {
      return { nilai: s.id, teks: s.nama + ' (' + s.kode + ')' };
    });
    if (!opsiMapel.length) {
      var p = document.createElement('p');
      p.className = 'galat';
      p.textContent = 'Belum ada mata pelajaran — tambahkan dulu di menu Mata Pelajaran.';
      isi.appendChild(p);
      return;
    }
    isi.appendChild(kolomForm('Mata pelajaran', buatSelect('f-ujian-mapel', opsiMapel, e ? e.subject_id : opsiMapel[0].nilai)));
    isi.appendChild(kolomForm('Nama sesi', buatInput('f-ujian-sesi', 'text', e ? e.nama_sesi : '', 'Contoh: Sesi 1')));
    isi.appendChild(kolomForm('Tanggal', buatInput('f-ujian-tanggal', 'date', e ? e.tanggal : '', '')));
    isi.appendChild(kolomForm('Waktu mulai', buatInput('f-ujian-mulai', 'text', e ? e.waktu_mulai : '', 'Contoh: 07:30')));
    isi.appendChild(kolomForm('Waktu selesai', buatInput('f-ujian-selesai', 'text', e ? e.waktu_selesai : '', 'Contoh: 09:30')));
    isi.appendChild(kolomForm('Durasi (menit)', buatInput('f-ujian-durasi', 'number', e ? e.durasi_menit : 120, '120')));
    isi.appendChild(kolomForm('Jumlah soal', buatInput('f-ujian-jumlah', 'number', e ? e.jumlah_soal : 0, '0 = semua soal aktif')));
    isi.appendChild(kolomForm('Token ujian', buatInput('f-ujian-token', 'text', e ? e.token : '', 'Token yang dibagikan ke peserta')));
    isi.appendChild(buatCheckbox('f-ujian-acak-soal', 'Acak urutan soal', e ? e.acak_soal : false));
    isi.appendChild(buatCheckbox('f-ujian-acak-pilihan', 'Acak urutan pilihan', e ? e.acak_pilihan : false));
    isi.appendChild(kolomForm('Batas percobaan', buatInput('f-ujian-batas', 'number', e ? e.batas_percobaan : 1, '1')));
    isi.appendChild(buatCheckbox('f-ujian-tampilkan', 'Tampilkan hasil ke peserta (publikasi nilai)', e ? e.tampilkan_hasil : false));
    isi.appendChild(buatCheckbox('f-ujian-latihan', 'Mode latihan (boleh aktif bersamaan, pelanggaran tidak dicatat)', e ? e.mode_latihan : false));
    isi.appendChild(buatCheckbox('f-ujian-aktif', 'Aktif (ujian resmi hanya satu; latihan boleh bersamaan)', e ? e.aktif : false));
    var simpan = document.createElement('button');
    simpan.type = 'button';
    simpan.className = 'tombol-utama tombol-penuh';
    simpan.textContent = 'Simpan';
    simpan.addEventListener('click', function () {
      var nama = nilaiInput('f-ujian-nama').trim();
      var token = nilaiInput('f-ujian-token').trim();
      if (!nama || !token) {
        tampilGalatModal('Nama ujian dan token wajib diisi.');
        return;
      }
      if (e && !peringatanSesiBerlangsung()) return;
      var payload = {
        nama: nama,
        subject_id: parseInt(nilaiInput('f-ujian-mapel'), 10),
        nama_sesi: nilaiInput('f-ujian-sesi').trim(),
        tanggal: nilaiInput('f-ujian-tanggal'),
        waktu_mulai: nilaiInput('f-ujian-mulai').trim(),
        waktu_selesai: nilaiInput('f-ujian-selesai').trim(),
        durasi_menit: parseInt(nilaiInput('f-ujian-durasi'), 10) || 120,
        jumlah_soal: parseInt(nilaiInput('f-ujian-jumlah'), 10) || 0,
        token: token,
        acak_soal: centangInput('f-ujian-acak-soal'),
        acak_pilihan: centangInput('f-ujian-acak-pilihan'),
        batas_percobaan: parseInt(nilaiInput('f-ujian-batas'), 10) || 1,
        tampilkan_hasil: centangInput('f-ujian-tampilkan'),
        mode_latihan: centangInput('f-ujian-latihan'),
        aktif: centangInput('f-ujian-aktif')
      };
      if (e) payload.id = e.id;
      simpan.disabled = true;
      apiAdmin('save_exam', payload)
        .then(function () {
          tutupModalAdmin();
          tampilToast('Ujian disimpan.');
          muatUjianAdmin();
          muatPortal();
        })
        .catch(function (err) {
          tampilGalatModal(pesanUntukKodeAdmin(err && err.code, err && err.message));
          simpan.disabled = false;
        });
    });
    isi.appendChild(simpan);
  }

  function hapusUjian(e) {
    if (!window.confirm('Hapus ujian ' + e.nama + '?')) return;
    apiAdmin('delete_exam', { id: e.id })
      .then(function () {
        tampilToast('Ujian dihapus.');
        muatUjianAdmin();
      })
      .catch(function (err) {
        aturPesanAdmin($('ujian-pesan'), pesanUntukKodeAdmin(err && err.code, err && err.message), true);
      });
  }

  /* ------------------------------ Hasil ujian ------------------------------ */
  function muatHasilAdmin() {
    var pesan = $('hasil-pesan');
    aturPesanAdmin(pesan, 'Memuat hasil ujian…', false);
    apiAdmin('list_exams', {})
      .then(function (data) {
        adminState.ujian = data.exams || [];
        var pilih = $('hasil-ujian-filter');
        if (pilih) {
          var nilaiLama = adminState.hasilFilterExamId;
          pilih.innerHTML = '';
          var semua = document.createElement('option');
          semua.value = '';
          semua.textContent = 'Semua ujian';
          pilih.appendChild(semua);
          adminState.ujian.forEach(function (e) {
            var o = document.createElement('option');
            o.value = e.id;
            o.textContent = e.nama + (e.nama_sesi ? ' — ' + e.nama_sesi : '');
            pilih.appendChild(o);
          });
          if (nilaiLama) pilih.value = String(nilaiLama);
          adminState.hasilFilterExamId = pilih.value ? parseInt(pilih.value, 10) : null;
        }
        renderPublikasiBar();
        return apiAdmin('list_results', adminState.hasilFilterExamId
          ? { exam_id: adminState.hasilFilterExamId } : {});
      })
      .then(function (data) {
        adminState.hasilTerakhir = data.rekap || [];
        renderHasil(adminState.hasilTerakhir);
        aturPesanAdmin(pesan, adminState.hasilTerakhir.length ? '' : 'Belum ada hasil ujian.', false);
      })
      .catch(function (err) {
        aturPesanAdmin(pesan, pesanUntukKodeAdmin(err && err.code, err && err.message), true);
      });
  }

  function renderPublikasiBar() {
    var wadah = $('hasil-publikasi');
    if (!wadah) return;
    wadah.innerHTML = '';
    var ujianTampil = adminState.hasilFilterExamId
      ? adminState.ujian.filter(function (e) { return e.id === adminState.hasilFilterExamId; })
      : adminState.ujian;
    ujianTampil.forEach(function (e) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'tombol-garis';
      b.textContent = e.tampilkan_hasil
        ? 'Sembunyikan nilai: ' + e.nama
        : 'Publikasikan nilai: ' + e.nama;
      b.addEventListener('click', function () {
        apiAdmin('publish_results', { exam_id: e.id, tampilkan: !e.tampilkan_hasil })
          .then(function () {
            tampilToast(e.tampilkan_hasil ? 'Nilai disembunyikan dari peserta.' : 'Nilai dipublikasikan ke peserta.');
            muatHasilAdmin();
          })
          .catch(function (err) {
            aturPesanAdmin($('hasil-pesan'), pesanUntukKodeAdmin(err && err.code, err && err.message), true);
          });
      });
      wadah.appendChild(b);
    });
  }

  function renderHasil(rekap) {
    var baris = rekap.map(function (r) {
      var p = r.participant || {};
      return [
        p.nama || '—', p.nomor_peserta || '—',
        formatSkor(r.skor),
        r.jumlah_benar != null ? r.jumlah_benar : '—',
        r.jumlah_salah != null ? r.jumlah_salah : '—',
        r.jumlah_kosong != null ? r.jumlah_kosong : '—',
        formatDurasi(r.durasi_detik),
        r.jumlah_pelanggaran != null ? r.jumlah_pelanggaran : '—',
        statusHasil(r),
        r.published ? 'Dipublikasikan' : 'Belum',
        selTombol(tombolAksi('Lihat Jawaban', function () { bukaRincianHasil(r.session_id); }))
      ];
    });
    isiWadah($('daftar-hasil'),
      rekap.length
        ? buatTabel(['Nama', 'Nomor', 'Nilai Akhir', 'Benar', 'Salah', 'Tidak Dijawab', 'Durasi', 'Pelanggaran', 'Status', 'Publikasi', 'Aksi'], baris)
        : null);
  }

  /* Format jawaban peserta untuk tampilan + ekspor (murni). */
  function formatJawabanPeserta(jawaban) {
    if (!jawaban) return '—';
    if (Array.isArray(jawaban.pilihan) && jawaban.pilihan.length) {
      return jawaban.pilihan.join(', ');
    }
    if (typeof jawaban.teks === 'string' && jawaban.teks.trim() !== '') {
      return jawaban.teks;
    }
    return '—';
  }

  /* Label benar/salah satu soal rincian (murni). */
  function benarSalahLabel(r) {
    if (!r) return '—';
    if (r.tipe === 'uraian') {
      if (r.nilai_uraian == null) return '—';
      return r.nilai_uraian >= r.bobot ? 'Benar' : 'Salah';
    }
    if (r.benar === true) return 'Benar';
    if (r.benar === false) return 'Salah';
    return '—';
  }

  function bukaRincianHasil(sessionId) {
    bukaModalAdmin('Rincian Jawaban');
    var isi = $('modal-admin-isi');
    var memuat = document.createElement('p');
    memuat.className = 'teks-redup';
    memuat.textContent = 'Memuat rincian jawaban…';
    isi.appendChild(memuat);
    apiAdmin('result_detail', { session_id: sessionId })
      .then(function (data) {
        isi.innerHTML = '';
        var p = data.participant || {};
        var e = data.exam || {};
        var h = data.hasil || {};
        var dl = document.createElement('dl');
        dl.className = 'daftar-ujian';
        [
          ['Peserta', (p.nama || '—') + ' (' + (p.nomor_peserta || '—') + ')'],
          ['Ujian', (e.nama || '—') + (e.nama_sesi ? ' — ' + e.nama_sesi : '')],
          ['Nilai akhir', formatSkor(h.skor)],
          ['Status', data.menunggu_uraian ? 'Menunggu penilaian uraian' : 'Final'],
          ['Publikasi', data.published ? 'Dipublikasikan' : 'Belum dipublikasikan']
        ].forEach(function (pasangan) {
          var dt = document.createElement('dt');
          dt.textContent = pasangan[0];
          var dd = document.createElement('dd');
          dd.textContent = String(pasangan[1]);
          dl.appendChild(dt);
          dl.appendChild(dd);
        });
        isi.appendChild(dl);
        if (!bolehNilaiUraian(data.published)) {
          var kunci = document.createElement('p');
          kunci.className = 'galat';
          kunci.textContent = 'Penilaian uraian terkunci karena hasil sudah dipublikasikan. Sembunyikan nilai dulu untuk menilai ulang.';
          isi.appendChild(kunci);
        }
        var rincian = data.rincian || [];
        if (!rincian.length) {
          var kosong = document.createElement('p');
          kosong.className = 'teks-redup';
          kosong.textContent = 'Belum ada jawaban pada sesi ini.';
          isi.appendChild(kosong);
          return;
        }
        var baris = rincian.map(function (r) {
          var selNilai = document.createElement('span');
          if (r.tipe === 'uraian' && apakahDijawab(r.jawaban)) {
            if (bolehNilaiUraian(data.published)) {
              var wadahNilai = document.createElement('span');
              wadahNilai.className = 'sel-nilai';
              var input = document.createElement('input');
              input.type = 'number';
              input.min = '0';
              input.max = String(r.bobot);
              input.step = '0.5';
              input.value = (r.nilai_uraian != null ? String(r.nilai_uraian) : '');
              input.setAttribute('aria-label', 'Nilai uraian soal ' + r.nomor + ' (bobot ' + r.bobot + ')');
              var simpanBtn = tombolAksi('Simpan', function () {
                simpanNilaiUraian(sessionId, r, input.value, data.published);
              });
              var hapusBtn = tombolAksi('Hapus', function () {
                simpanNilaiUraian(sessionId, r, null, data.published);
              }, 'tombol-bahaya');
              wadahNilai.appendChild(input);
              wadahNilai.appendChild(simpanBtn);
              if (r.nilai_uraian != null) wadahNilai.appendChild(hapusBtn);
              selNilai = wadahNilai;
            } else {
              selNilai.textContent = (r.nilai_uraian != null ? String(r.nilai_uraian) : '—') + ' / ' + r.bobot;
            }
          } else if (r.tipe === 'uraian') {
            selNilai.textContent = '—';
          } else {
            selNilai.textContent = '—';
          }
          return [
            r.nomor, r.tipe,
            (r.pertanyaan || '').length > 100 ? r.pertanyaan.slice(0, 100) + '…' : (r.pertanyaan || ''),
            formatJawabanPeserta(r.jawaban),
            benarSalahLabel(r),
            selNilai
          ];
        });
        isi.appendChild(buatTabel(
          ['No.', 'Tipe', 'Pertanyaan', 'Jawaban Peserta', 'Benar/Salah', 'Nilai Uraian'],
          baris));
        var catatan = document.createElement('p');
        catatan.className = 'teks-redup teks-kecil';
        catatan.textContent = 'Kunci jawaban tampil di kolom ini hanya untuk admin: ' +
          'jawaban benar ditandai "Benar". Nilai uraian 0 sampai bobot soal.';
        isi.appendChild(catatan);
      })
      .catch(function (err) {
        tampilGalatModal(pesanUntukKodeAdmin(err && err.code, err && err.message));
      });
  }

  function simpanNilaiUraian(sessionId, r, nilaiMentah, published) {
    if (!bolehNilaiUraian(published)) {
      tampilGalatModal('Penilaian terkunci karena hasil sudah dipublikasikan.');
      return;
    }
    var nilai = null;
    if (nilaiMentah !== null && nilaiMentah !== '' && nilaiMentah !== undefined) {
      nilai = parseFloat(nilaiMentah);
      if (isNaN(nilai) || nilai < 0 || nilai > r.bobot) {
        tampilGalatModal('Nilai uraian harus 0 sampai ' + r.bobot + ' (bobot soal).');
        return;
      }
    }
    apiAdmin('grade_essay', { session_id: sessionId, question_id: r.question_id, nilai: nilai })
      .then(function (data) {
        var h = data.hasil || {};
        tampilToast('Nilai uraian disimpan. Nilai akhir: ' +
          (h.skor != null ? h.skor : '—') +
          (h.menunggu_uraian ? ' (masih menunggu penilaian uraian)' : ' (final)') + '.');
        bukaRincianHasil(sessionId);
        muatHasilAdmin();
      })
      .catch(function (err) {
        tampilGalatModal(pesanUntukKodeAdmin(err && err.code, err && err.message));
      });
  }

  /* ------------------------------ Ekspor ------------------------------ */
  /* Susun data ekspor dari jawaban export_data (murni — satu sumber dengan
     rekap layar; klien TIDAK menghitung ulang nilai). */
  function bangunDataEkspor(data) {
    var rekap = data.rekap || [];
    var rincian = data.rincian || [];
    var kepalaRekap = ['Nama', 'Nomor Peserta', 'Ujian', 'Nilai Akhir', 'Benar',
      'Salah', 'Tidak Dijawab', 'Durasi (detik)', 'Jumlah Pelanggaran',
      'Status', 'Dipublikasikan'];
    var barisRekap = rekap.map(function (r) {
      var p = r.participant || {};
      var e = r.exam || {};
      return [
        p.nama || '', p.nomor_peserta || '', e.nama || '',
        r.skor != null ? r.skor : '',
        r.jumlah_benar != null ? r.jumlah_benar : '',
        r.jumlah_salah != null ? r.jumlah_salah : '',
        r.jumlah_kosong != null ? r.jumlah_kosong : '',
        r.durasi_detik != null ? r.durasi_detik : '',
        r.jumlah_pelanggaran != null ? r.jumlah_pelanggaran : '',
        statusHasil(r),
        r.published ? 'Ya' : 'Tidak'
      ];
    });
    var kepalaRincian = ['Nama', 'Nomor Peserta', 'Ujian', 'No. Soal', 'Tipe',
      'Pertanyaan', 'Jawaban Peserta', 'Benar/Salah', 'Nilai Uraian', 'Bobot'];
    var barisRincian = [];
    rincian.forEach(function (sesi) {
      var p = sesi.participant || {};
      var e = sesi.exam || {};
      (sesi.soal || []).forEach(function (r) {
        barisRincian.push([
          p.nama || '', p.nomor_peserta || '', e.nama || '',
          r.nomor != null ? r.nomor : '',
          r.tipe || '',
          r.pertanyaan || '',
          formatJawabanPeserta(r.jawaban),
          benarSalahLabel(r),
          r.nilai_uraian != null ? r.nilai_uraian : '',
          r.bobot != null ? r.bobot : ''
        ]);
      });
    });
    var skorAngka = rekap
      .map(function (r) { return r.skor; })
      .filter(function (s) { return s != null; });
    var rata = skorAngka.length
      ? Math.round(skorAngka.reduce(function (a, b) { return a + b; }, 0) / skorAngka.length * 100) / 100
      : '';
    var menunggu = rekap.filter(function (r) { return r.menunggu_uraian; }).length;
    var ringkasan = [
      ['Jumlah peserta', rekap.length],
      ['Rata-rata nilai akhir', rata],
      ['Menunggu penilaian uraian', menunggu],
      ['Jumlah jawaban (rincian)', barisRincian.length]
    ];
    return {
      rekap: [kepalaRekap].concat(barisRekap),
      rincian: [kepalaRincian].concat(barisRincian),
      ringkasan: [['Keterangan', 'Nilai']].concat(ringkasan)
    };
  }

  /* Baris teks untuk PDF (murni — dipakai jsPDF di browser, diuji di Node). */
  function bangunTeksPdf(data) {
    var ekspor = bangunDataEkspor(data);
    var baris = [];
    baris.push('CBT TKA SDN 1 GERDUREN 2026 — Rekap Hasil Ujian');
    baris.push('');
    ekspor.rekap.forEach(function (r, i) {
      baris.push(r.join(' | '));
      if (i === 0) baris.push('------------------------------------------------------------');
    });
    baris.push('');
    baris.push('Ringkasan');
    ekspor.ringkasan.forEach(function (r) { baris.push(r.join(': ')); });
    baris.push('');
    baris.push('Rincian Jawaban per Peserta');
    ekspor.rincian.forEach(function (r, i) {
      baris.push(r.join(' | '));
      if (i === 0) baris.push('------------------------------------------------------------');
    });
    return baris;
  }

  function namaBerkasEkspor(ekstensi) {
    var kini = new Date();
    function dua(n) { return (n < 10 ? '0' : '') + n; }
    return 'rekap-hasil-cbt-tka-' + kini.getFullYear() + '-' +
      dua(kini.getMonth() + 1) + '-' + dua(kini.getDate()) + '.' + ekstensi;
  }

  function unduhBlob(blob, namaBerkas) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = namaBerkas;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  function unduhEkspor(format, examId, pesanEl) {
    var payload = examId ? { exam_id: examId } : {};
    apiAdmin('export_data', payload)
      .then(function (data) {
        var ekspor = bangunDataEkspor(data);
        if (ekspor.rekap.length <= 1) {
          if (pesanEl) pesanEl.textContent = 'Belum ada hasil untuk diekspor.';
          tampilToast('Belum ada hasil untuk diekspor.');
          return;
        }
        if (format === 'xlsx') {
          if (!window.XLSX) {
            if (pesanEl) pesanEl.textContent = 'Pustaka Excel tidak termuat di halaman ini.';
            return;
          }
          var wb = window.XLSX.utils.book_new();
          window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.aoa_to_sheet(ekspor.rekap), 'Rekap');
          window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.aoa_to_sheet(ekspor.rincian), 'Rincian Jawaban');
          window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.aoa_to_sheet(ekspor.ringkasan), 'Ringkasan');
          var array = window.XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
          unduhBlob(new Blob([array], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), namaBerkasEkspor('xlsx'));
          if (pesanEl) pesanEl.textContent = 'Excel diunduh (' + (ekspor.rekap.length - 1) + ' peserta).';
        } else {
          if (!window.jspdf || !window.jspdf.jsPDF) {
            if (pesanEl) pesanEl.textContent = 'Pustaka PDF tidak termuat di halaman ini.';
            return;
          }
          var doc = new window.jspdf.jsPDF();
          var barisTeks = bangunTeksPdf(data);
          var y = 14;
          barisTeks.forEach(function (teksBaris) {
            var potong = doc.splitTextToSize(teksBaris, 180);
            potong.forEach(function (bagian) {
              if (y > 280) { doc.addPage(); y = 14; }
              doc.text(bagian, 10, y);
              y += 6;
            });
          });
          doc.save(namaBerkasEkspor('pdf'));
          if (pesanEl) pesanEl.textContent = 'PDF diunduh (' + (ekspor.rekap.length - 1) + ' peserta).';
        }
      })
      .catch(function (err) {
        if (pesanEl) pesanEl.textContent = pesanUntukKodeAdmin(err && err.code, err && err.message);
      });
  }

  /* ------------------------------ Pengaturan ------------------------------ */
  function muatPengaturan() {
    var pesan = $('pengaturan-pesan');
    aturPesanAdmin(pesan, 'Memuat pengaturan…', false);
    apiAdmin('get_settings', {})
      .then(function (data) {
        var pengaturan = data.pengaturan || {};
        var input = $('pengaturan-nama');
        if (input) input.value = pengaturan.nama_sekolah || 'SD Negeri 1 Gerduren';
        aturPesanAdmin(pesan, '', false);
        return panggilApi('portal_status', {});
      })
      .then(function (data) {
        var wadah = $('pengaturan-status');
        if (!wadah) return;
        wadah.innerHTML = '';
        var dl = document.createElement('dl');
        dl.className = 'daftar-ujian';
        [
          ['Server siap', yaTidak(data.serverSiap)],
          ['Akun admin ada', yaTidak(data.hasAdmin)],
          ['Ujian aktif', daftarUjianAktif(data).length
            ? daftarUjianAktif(data).map(function (e) { return e.nama; }).join('; ')
            : 'Belum ada'],
          ['Waktu server', formatJam(data.waktuServer) || '—']
        ].forEach(function (pasangan) {
          var dt = document.createElement('dt');
          dt.textContent = pasangan[0];
          var dd = document.createElement('dd');
          dd.textContent = String(pasangan[1]);
          dl.appendChild(dt);
          dl.appendChild(dd);
        });
        wadah.appendChild(dl);
      })
      .catch(function (err) {
        aturPesanAdmin(pesan, pesanUntukKodeAdmin(err && err.code, err && err.message), true);
      });
  }

  function simpanPengaturan() {
    var nama = nilaiInput('pengaturan-nama').trim();
    if (!nama) {
      aturPesanAdmin($('pengaturan-pesan'), 'Nama sekolah wajib diisi.', true);
      return;
    }
    apiAdmin('save_settings', { kunci: 'nama_sekolah', nilai: nama })
      .then(function () {
        teks($('nama-sekolah-header'), nama);
        teks($('nama-sekolah-portal'), nama);
        tampilToast('Nama sekolah disimpan.');
        aturPesanAdmin($('pengaturan-pesan'), 'Nama sekolah disimpan.', false);
      })
      .catch(function (err) {
        aturPesanAdmin($('pengaturan-pesan'), pesanUntukKodeAdmin(err && err.code, err && err.message), true);
      });
  }

  /* ------------------------------ Ikatan kejadian admin ------------------------------ */
  function ikatAdmin() {
    var tombolNav = document.querySelectorAll('.admin-nav-tombol');
    for (var i = 0; i < tombolNav.length; i++) {
      tombolNav[i].addEventListener('click', function () {
        tampilMenuAdmin(this.getAttribute('data-menu'));
      });
    }

    var tambahPeserta = $('tombol-tambah-peserta');
    if (tambahPeserta) tambahPeserta.addEventListener('click', function () { bukaFormPeserta(null); });
    var imporPeserta = $('impor-peserta-berkas');
    if (imporPeserta) {
      imporPeserta.addEventListener('change', function () {
        imporPesertaDariBerkas(imporPeserta.files && imporPeserta.files[0]);
        imporPeserta.value = '';
      });
    }

    var tambahMapel = $('tombol-tambah-mapel');
    if (tambahMapel) tambahMapel.addEventListener('click', function () { bukaFormMapel(null); });

    var soalMapel = $('soal-mapel');
    if (soalMapel) soalMapel.addEventListener('change', muatDaftarSoal);
    var tambahSoal = $('tombol-tambah-soal');
    if (tambahSoal) tambahSoal.addEventListener('click', function () { bukaFormSoal(null); });
    var imporSoal = $('impor-soal-berkas');
    if (imporSoal) {
      imporSoal.addEventListener('change', function () {
        imporSoalDariBerkas(imporSoal.files && imporSoal.files[0]);
        imporSoal.value = '';
      });
    }

    var tambahUjian = $('tombol-tambah-ujian');
    if (tambahUjian) {
      tambahUjian.addEventListener('click', function () {
        pastikanMapel().then(function () { bukaFormUjian(null); });
      });
    }

    var hasilFilter = $('hasil-ujian-filter');
    if (hasilFilter) {
      hasilFilter.addEventListener('change', function () {
        adminState.hasilFilterExamId = hasilFilter.value ? parseInt(hasilFilter.value, 10) : null;
        renderPublikasiBar();
        apiAdmin('list_results', adminState.hasilFilterExamId
          ? { exam_id: adminState.hasilFilterExamId } : {})
          .then(function (data) {
            adminState.hasilTerakhir = data.rekap || [];
            renderHasil(adminState.hasilTerakhir);
          })
          .catch(function (err) {
            aturPesanAdmin($('hasil-pesan'), pesanUntukKodeAdmin(err && err.code, err && err.message), true);
          });
      });
    }

    var eksporXlsxDasbor = $('ekspor-xlsx-dasbor');
    if (eksporXlsxDasbor) eksporXlsxDasbor.addEventListener('click', function () {
      unduhEkspor('xlsx', null, $('dasbor-ekspor-pesan'));
    });
    var eksporPdfDasbor = $('ekspor-pdf-dasbor');
    if (eksporPdfDasbor) eksporPdfDasbor.addEventListener('click', function () {
      unduhEkspor('pdf', null, $('dasbor-ekspor-pesan'));
    });
    var eksporXlsxHasil = $('ekspor-xlsx-hasil');
    if (eksporXlsxHasil) eksporXlsxHasil.addEventListener('click', function () {
      unduhEkspor('xlsx', adminState.hasilFilterExamId, $('hasil-ekspor-pesan'));
    });
    var eksporPdfHasil = $('ekspor-pdf-hasil');
    if (eksporPdfHasil) eksporPdfHasil.addEventListener('click', function () {
      unduhEkspor('pdf', adminState.hasilFilterExamId, $('hasil-ekspor-pesan'));
    });

    var simpanPeng = $('tombol-simpan-pengaturan');
    if (simpanPeng) simpanPeng.addEventListener('click', simpanPengaturan);

    var tutupModal = $('tombol-tutup-modal-admin');
    if (tutupModal) tutupModal.addEventListener('click', tutupModalAdmin);
    var modal = $('modal-admin');
    if (modal) {
      modal.addEventListener('click', function (e) {
        if (e.target === modal) tutupModalAdmin();
      });
    }
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') tutupModalAdmin();
    });
  }

  /* Diekspos hanya untuk pengujian logika D-3 tanpa jaringan. */
  window.CBT_TKA_D3 = {
    apiAdmin: apiAdmin,
    pesanUntukKodeAdmin: pesanUntukKodeAdmin,
    statusHasil: statusHasil,
    bolehNilaiUraian: bolehNilaiUraian,
    kunciTampilan: kunciTampilan,
    formatJawabanPeserta: formatJawabanPeserta,
    benarSalahLabel: benarSalahLabel,
    bangunDataEkspor: bangunDataEkspor,
    bangunTeksPdf: bangunTeksPdf,
    tampilMenuAdmin: tampilMenuAdmin
  };

  /* Diekspos hanya untuk pengujian logika render tanpa jaringan. */
  window.CBT_TKA_D1 = {
    renderPortal: renderPortal,
    renderPortalGagal: renderPortalGagal,
    pesanUntukKodeLogin: pesanUntukKodeLogin,
    konfigurasiSiap: konfigurasiSiap
  };

  /* Diekspos hanya untuk pengujian logika D-2 tanpa jaringan. */
  window.CBT_TKA_D2 = {
    mulberry32: mulberry32,
    acakDenganSeed: acakDenganSeed,
    susunSoal: susunSoal,
    apakahDijawab: apakahDijawab,
    tingkatPelanggaran: tingkatPelanggaran,
    labelStatusSinkron: labelStatusSinkron,
    tentukanStatusSinkron: tentukanStatusSinkron,
    formatSisa: formatSisa,
    formatDurasi: formatDurasi,
    pesanUntukKodePeserta: pesanUntukKodePeserta,
    TEKS_DIALOG_SELESAI: TEKS_DIALOG_SELESAI,
    DEBOUNCE_AUTOSAVE_MS: DEBOUNCE_AUTOSAVE_MS
  };
})();
