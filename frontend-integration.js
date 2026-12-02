/* =====================================================================
   PENYESUAIAN FRONT END (index.html) AGAR TERHUBUNG KE BACK END
   Hanya 3 bagian kecil. Bagian 1 & 2 wajib, bagian 3 opsional.
   ===================================================================== */

/* ---------- 1) Survei (sekitar baris 1092) ----------
   GANTI baris:
     const GOOGLE_SCRIPT_URL = 'https://script.google.com/macros/s/.../exec';
   MENJADI: */
const API_BASE = 'https://ALAMAT-SERVER-ANDA';          // tanpa garis miring di akhir
const GOOGLE_SCRIPT_URL = `${API_BASE}/api/survey`;      // nama konstanta dibiarkan agar kode lain tidak perlu diubah
/* Sisanya TIDAK perlu diubah: body URLSearchParams dan pembacaan
   `result.status === 'success'` sudah cocok dengan balasan server. */


/* ---------- 2) Penghitung pengunjung (sekitar baris 2656) ----------
   GANTI seluruh fungsi updateVisitorCount (yang memakai localStorage) dengan: */
const updateVisitorCount = async () => {
  const el = document.querySelector('#visitor-count');
  if (!el) return;
  try {
    const counted = sessionStorage.getItem('sipVisitCounted') === '1'; // 1 kunjungan per sesi browser
    const res = await fetch(`${API_BASE}/api/${counted ? 'visits' : 'visit'}`, { method: counted ? 'GET' : 'POST' });
    const data = await res.json();
    sessionStorage.setItem('sipVisitCounted', '1');
    el.textContent = Number(data.total).toLocaleString('id-ID');
  } catch (e) {
    console.error(e); // jika server tidak terjangkau, angka tidak diubah
  }
};


/* ---------- 3) OPSIONAL: angka grafik dari server (sekitar baris 2849) ----------
   Angka grafik "Status Pembahasan" di front end ditulis manual (chartStatusDataByYear).
   Untuk 2026 tertulis Penyusunan = 6, padahal data Ranperda (di front end maupun server)
   menghasilkan 5. Dengan kode ini angka dihitung server dari data Ranperda.

   a. Tepat SEBELUM `const getChartData = (year) => {` tambahkan: */
let serverSummary = null;
fetch(`${API_BASE}/api/public`)
  .then((r) => r.json())
  .then((d) => {
    serverSummary = d.summary;
    document.querySelector('[data-chart-year].active')?.click(); // segarkan grafik
  })
  .catch((e) => console.error(e));
/*
   b. Di DALAM getChartData, baris pertama setelah `{` tambahkan: */
//   const s = serverSummary?.[year];
//   if (s) return { pengusul: s.pengusul, status: s.status, labels: stageLabels };
