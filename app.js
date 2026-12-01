const API_URL = window.location.hostname === "127.0.0.1" || window.location.hostname === "localhost"
    ? "http://127.0.0.1:8080"
    : "";

const KISISEL_URUN_DEPOSU_ANAHTARI = "firsat_dedektoru_kisisel_urunler_v1";
const KISISEL_SECILI_DEPOSU_ANAHTARI = "firsat_dedektoru_secili_idler_v1";

let mevcutToplamMaliyet = 0;
let tumUrunler = [];
let seciliUrunIdleri = new Set();
let aktifGrafik = null;
let sonCekilenAdreseKargo = 0;
let bildirilenHedefDurumlari = new Set();

document.addEventListener("DOMContentLoaded", () => {
    takimyildizBaslat();
    bildirimButonuDurumunuGuncelle();

    const kayitliButce = localStorage.getItem("kullaniciHedefButce");
    if (kayitliButce) {
        document.getElementById("hedefButceInput").value = kayitliButce;
    }

    const linkInputEl = document.getElementById("link");
    if (linkInputEl) {
        linkInputEl.addEventListener("input", () => {
            const tahmin = linktenBilgiCikar(linkInputEl.value);
            if (tahmin.site) document.getElementById("site").value = tahmin.site;
            if (tahmin.ad) document.getElementById("ad").value = tahmin.ad;
        });
    }

    filtreCubuguOlustur();
    urunleriYukle();
});

function kisiselUrunleriOku() {
    try {
        const ham = localStorage.getItem(KISISEL_URUN_DEPOSU_ANAHTARI);
        const liste = ham ? JSON.parse(ham) : [];
        return Array.isArray(liste) ? liste : [];
    } catch (e) {
        console.warn("Yerel ürün listesi okunamadı:", e);
        return [];
    }
}

function kisiselUrunleriYaz(liste) {
    try {
        localStorage.setItem(KISISEL_URUN_DEPOSU_ANAHTARI, JSON.stringify(liste));
        localStorage.setItem(
            KISISEL_SECILI_DEPOSU_ANAHTARI,
            JSON.stringify([...seciliUrunIdleri])
        );
    } catch (e) {
        console.warn("Yerel ürün listesi kaydedilemedi:", e);
    }
}

function kisiselSeciliIdleriOku(mevcutUrunler) {
    const gecerliIdSeti = new Set(mevcutUrunler.map(u => u.id));
    try {
        const hamSecili = localStorage.getItem(KISISEL_SECILI_DEPOSU_ANAHTARI);
        if (hamSecili !== null) {
            const dizi = JSON.parse(hamSecili);
            if (Array.isArray(dizi)) {
                return new Set(dizi.filter(id => gecerliIdSeti.has(id)));
            }
        }
    } catch (e) {
        console.warn("Seçili ürünler okunamadı:", e);
    }
    return new Set(mevcutUrunler.map(u => u.id));
}

function urunAnalizMetrikleriniHesapla(urun) {
    const fiyat = Math.max(0, parseFloat(urun.fiyat) || 0);
    const kargo = Math.max(0, parseFloat(urun.kargo) || 0);
    const netMaliyet = Number((fiyat + kargo).toFixed(2));
    const saticiPuani = Math.min(10, Math.max(1, parseFloat(urun.satici_puani) || 9.0));
    const minHedef = Math.max(0, parseFloat(urun.min_hedef) || 0);
    const maxHedef = Math.max(0, parseFloat(urun.max_hedef) || 0);
    const etiketFiyati = Math.max(0, parseFloat(urun.etiket_fiyati) || parseFloat(urun.ilk_fiyat) || 0);

    const gecmis = Array.isArray(urun.gecmis) && urun.gecmis.length > 0
        ? urun.gecmis
        : [{ tarih: new Date().toLocaleDateString("tr-TR"), fiyat: netMaliyet }];

    const gecmisFiyatlar = gecmis.map(g => parseFloat(g.fiyat) || netMaliyet).filter(v => v > 0);
    const ortalamaFiyat = gecmisFiyatlar.length > 0
        ? gecmisFiyatlar.reduce((a, b) => a + b, 0) / gecmisFiyatlar.length
        : netMaliyet;

    let skor = Math.round(saticiPuani * 7.5);
    if (kargo === 0) skor += 10;
    if (etiketFiyati > fiyat && fiyat > 0) {
        const indirimYuzde = ((etiketFiyati - fiyat) / etiketFiyati) * 100;
        skor += Math.min(15, Math.round(indirimYuzde * 0.4));
    }
    if (ortalamaFiyat > 0 && netMaliyet < ortalamaFiyat) {
        skor += 8;
    } else if (ortalamaFiyat > 0 && netMaliyet > ortalamaFiyat * 1.12) {
        skor -= 12;
    }
    skor = Math.min(99, Math.max(25, skor));

    let kararRozeti = "🟡 Normal Fiyat";
    let kararAciklama = "Fiyat piyasa ortalaması bandında seyrediyor.";

    const minUygun = minHedef > 0 ? netMaliyet >= minHedef : true;
    const maxUygun = maxHedef > 0 ? netMaliyet <= maxHedef : false;

    if (maxHedef > 0 && minUygun && maxUygun) {
        kararRozeti = "🎯 Hedef Aralıkta";
        kararAciklama = `Net maliyet (${netMaliyet.toFixed(2)} TL) belirlediğin ${minHedef} - ${maxHedef} TL aralığında.`;
    } else if (etiketFiyati > fiyat && ((etiketFiyati - fiyat) / etiketFiyati) >= 0.15) {
        kararRozeti = "🟢 Fırsat Ürünü";
        kararAciklama = "Etiket fiyatına göre belirgin indirim yakalandı.";
    } else if (ortalamaFiyat > 0 && netMaliyet > ortalamaFiyat * 1.15) {
        kararRozeti = "🔴 Şişirilmiş Fiyat";
        kararAciklama = "Geçmiş ortalamanın üzerinde; fiyatın geri çekilmesi beklenebilir.";
    }

    return {
        ...urun,
        fiyat,
        kargo,
        net_maliyet: netMaliyet,
        satici_puani: saticiPuani,
        etiket_fiyati: etiketFiyati,
        ilk_fiyat: etiketFiyati,
        min_hedef: minHedef,
        max_hedef: maxHedef,
        gecmis,
        fiyat_guven_skoru: skor,
        karar_rozeti: kararRozeti,
        karar_aciklama: kararAciklama
    };
}

function bildirimButonuDurumunuGuncelle() {
    const btn = document.getElementById("bildirimButonu");
    if (!btn) return;
    if (!("Notification" in window)) {
        btn.innerText = "🔔 Sayfa İçi Alarm Aktif";
        return;
    }
    if (Notification.permission === "granted") {
        btn.innerText = "🔔 Bildirimler Açık";
        btn.style.color = "#34d399";
        btn.style.borderColor = "rgba(52, 211, 153, 0.45)";
    } else if (Notification.permission === "denied") {
        btn.innerText = "🔕 Bildirim İzni Kapalı";
    } else {
        btn.innerText = "🔔 Bildirimleri Aç";
    }
}

async function bildirimIzniIste() {
    if (!("Notification" in window)) {
        toastGoster("Tarayıcın masaüstü bildirimlerini desteklemiyor; hedef fiyat alarmları sayfa içinde gösterilecek.");
        return;
    }
    const izin = await Notification.requestPermission();
    bildirimButonuDurumunuGuncelle();
    if (izin === "granted") {
        toastGoster("Fiyat düşüşü bildirimleri açıldı! Ürünler hedef aralığına girdiğinde haber vereceğim.");
    } else {
        toastGoster("Bildirim izni verilmedi; hedef aralığa giren ürünleri sayfa içinde uyaracağım.");
    }
}

function toastGoster(mesaj) {
    const toast = document.getElementById("bildirimToast");
    const metin = document.getElementById("bildirimToastMesaj");
    if (!toast || !metin) return;
    metin.innerHTML = mesaj;
    toast.style.display = "block";
    clearTimeout(window._toastTimer);
    window._toastTimer = setTimeout(() => {
        toast.style.display = "none";
    }, 6500);
}

function toastKapat() {
    const toast = document.getElementById("bildirimToast");
    if (toast) toast.style.display = "none";
}

function hedefFiyatAlarmlariniKontrolEt() {
    const yeniSet = new Set();
    tumUrunler.forEach(u => {
        const minH = parseFloat(u.min_hedef) || 0;
        const maxH = parseFloat(u.max_hedef) || 0;
        const net = parseFloat(u.net_maliyet) || 0;

        const minUygun = minH > 0 ? net >= minH : true;
        const maxUygun = maxH > 0 ? net <= maxH : false;

        if (maxH > 0 && minUygun && maxUygun) {
            const anahtar = `${u.id}-${net.toFixed(2)}-${minH}-${maxH}`;
            yeniSet.add(anahtar);

            if (!bildirilenHedefDurumlari.has(anahtar)) {
                const mesaj = `<strong>${u.ad}</strong> (${net.toFixed(2)} TL) belirlediğin <strong>${minH} - ${maxH} TL</strong> hedef aralığında!`;
                toastGoster(mesaj);
                if ("Notification" in window && Notification.permission === "granted") {
                    try {
                        new Notification("FırsatDedektörü — Hedef Fiyat Yakalandı!", {
                            body: `${u.ad} şu an ${net.toFixed(2)} TL (Hedef: ${minH} - ${maxH} TL)`
                        });
                    } catch (e) {
                        console.warn("Bildirim gösterilemedi:", e);
                    }
                }
            }
        }
    });
    bildirilenHedefDurumlari = yeniSet;
}

/* İnteraktif Geometrik Takımyıldız Arka Plan Animasyonu */
function takimyildizBaslat() {
    const canvas = document.getElementById("constellationCanvas");
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    let width = (canvas.width = window.innerWidth);
    let height = (canvas.height = window.innerHeight);

    const mouse = { x: null, y: null, radius: 150 };
    window.addEventListener("mousemove", (e) => {
        mouse.x = e.x;
        mouse.y = e.y;
    });
    window.addEventListener("mouseleave", () => {
        mouse.x = null;
        mouse.y = null;
    });
    window.addEventListener("resize", () => {
        width = canvas.width = window.innerWidth;
        height = canvas.height = window.innerHeight;
    });

    const nodeCount = Math.min(75, Math.floor((width * height) / 18000));
    const nodes = Array.from({ length: nodeCount }, () => ({
        x: Math.random() * width,
        y: Math.random() * height,
        vx: (Math.random() - 0.5) * 0.45,
        vy: (Math.random() - 0.5) * 0.45,
        r: Math.random() * 1.8 + 1
    }));

    function animate() {
        ctx.clearRect(0, 0, width, height);

        for (let i = 0; i < nodes.length; i++) {
            const p = nodes[i];
            p.x += p.vx;
            p.y += p.vy;

            if (p.x < 0 || p.x > width) p.vx *= -1;
            if (p.y < 0 || p.y > height) p.vy *= -1;

            ctx.beginPath();
            ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
            ctx.fillStyle = "rgba(129, 140, 248, 0.75)";
            ctx.fill();

            for (let j = i + 1; j < nodes.length; j++) {
                const p2 = nodes[j];
                const dist = Math.hypot(p.x - p2.x, p.y - p2.y);
                if (dist < 130) {
                    ctx.beginPath();
                    ctx.moveTo(p.x, p.y);
                    ctx.lineTo(p2.x, p2.y);
                    ctx.strokeStyle = `rgba(99, 102, 241, ${(1 - dist / 130) * 0.25})`;
                    ctx.lineWidth = 1;
                    ctx.stroke();
                }
            }

            if (mouse.x !== null && mouse.y !== null) {
                const mDist = Math.hypot(p.x - mouse.x, p.y - mouse.y);
                if (mDist < mouse.radius) {
                    ctx.beginPath();
                    ctx.moveTo(p.x, p.y);
                    ctx.lineTo(mouse.x, mouse.y);
                    ctx.strokeStyle = `rgba(34, 211, 238, ${(1 - mDist / mouse.radius) * 0.55})`;
                    ctx.lineWidth = 1.2;
                    ctx.stroke();
                }
            }
        }
        requestAnimationFrame(animate);
    }
    animate();
}

function filtreCubuguOlustur() {
    const liste = document.getElementById("urunListesi");
    if (!liste || document.getElementById("filtreAracCubugu")) return;

    const bar = document.createElement("div");
    bar.id = "filtreAracCubugu";
    bar.style = "display:flex; flex-wrap:wrap; gap:10px; align-items:center; background:rgba(15, 23, 42, 0.65); backdrop-filter:blur(16px); border:1px solid rgba(148, 163, 184, 0.16); padding:14px; border-radius:16px; margin-bottom:20px;";
    bar.innerHTML = `
        <input type="text" id="aramaKutusu" oninput="listeyiRenderEt()" placeholder="🔍 Ürün adında ara..." style="flex:2; min-width:180px;">
        <select id="siteFiltresi" onchange="listeyiRenderEt()" style="flex:1; min-width:130px;">
            <option value="HEPSI">Tüm Siteler</option>
        </select>
        <select id="durumFiltresi" onchange="listeyiRenderEt()" style="flex:1; min-width:150px;">
            <option value="HEPSI">Tüm Durumlar</option>
            <option value="FIRSAT">🟢 Fırsat & Hedef</option>
            <option value="NORMAL">🟡 Normal Fiyat</option>
            <option value="PAHALI">🔴 Şişirilmiş Fiyat</option>
        </select>
        <select id="siralamaSecimi" onchange="listeyiRenderEt()" style="flex:1; min-width:150px;">
            <option value="VARSAYILAN">Sıralama: Varsayılan</option>
            <option value="FIYAT_ARTAN">Fiyat: Ucuzdan Pahalıya</option>
            <option value="FIYAT_AZALAN">Fiyat: Pahalıdan Ucuza</option>
            <option value="INDIRIM">En Yüksek İndirim (%)</option>
            <option value="SKOR">En Yüksek Güven Skoru</option>
        </select>
    `;
    liste.parentNode.insertBefore(bar, liste);
}

function siteFiltreSecenekleriniGuncelle() {
    const siteSelect = document.getElementById("siteFiltresi");
    if (!siteSelect) return;
    const mevcutSecim = siteSelect.value;
    const siteler = [...new Set(tumUrunler.map(u => u.site).filter(Boolean))];
    siteSelect.innerHTML = `<option value="HEPSI">Tüm Siteler (${tumUrunler.length})</option>`;
    siteler.forEach(s => {
        const opt = document.createElement("option");
        opt.value = s;
        opt.innerText = s;
        siteSelect.appendChild(opt);
    });
    if ([...siteSelect.options].some(o => o.value === mevcutSecim)) {
        siteSelect.value = mevcutSecim;
    }
}

async function urunleriYukle() {
    const hamListe = kisiselUrunleriOku();
    tumUrunler = hamListe.map(urunAnalizMetrikleriniHesapla);
    seciliUrunIdleri = kisiselSeciliIdleriOku(tumUrunler);
    kisiselUrunleriYaz(tumUrunler);

    siteFiltreSecenekleriniGuncelle();
    sepetToplaminiHesapla();
    listeyiRenderEt();
    hedefFiyatAlarmlariniKontrolEt();
}

function sepetSecimiDegisti(urunId, isChecked) {
    if (isChecked) {
        seciliUrunIdleri.add(urunId);
    } else {
        seciliUrunIdleri.delete(urunId);
    }
    kisiselUrunleriYaz(tumUrunler);
    sepetToplaminiHesapla();
    listeyiRenderEt();
}

function sepetToplaminiHesapla() {
    mevcutToplamMaliyet = tumUrunler
        .filter(u => seciliUrunIdleri.has(u.id))
        .reduce((acc, u) => acc + u.net_maliyet, 0);

    document.getElementById("toplamMaliyet").innerText = `${mevcutToplamMaliyet.toFixed(2)} TL`;
    butceKontrolEt();
    akilliOzetGuncelle();
}

function akilliOzetGuncelle() {
    const ozetEl = document.getElementById("akilliOzetMetni");
    const tasarrufEl = document.getElementById("toplamTasarrufRozeti");
    if (!ozetEl) return;

    if (tumUrunler.length === 0) {
        ozetEl.innerHTML = "Henüz takip edilen ürün bulunmuyor. İlk ürün linkini yapıştırdığında otonom karar motoru burada senin için en kârlı alım stratejisini oluşturacak.";
        if (tasarrufEl) tasarrufEl.innerText = "";
        return;
    }

    const seciliUrunler = tumUrunler.filter(u => seciliUrunIdleri.has(u.id));
    const toplamTasarruf = seciliUrunler.reduce((acc, u) => {
        const eski = u.etiket_fiyati || u.ilk_fiyat || u.fiyat;
        return acc + (eski > u.fiyat ? (eski - u.fiyat) : 0);
    }, 0);

    if (tasarrufEl) {
        tasarrufEl.innerText = toplamTasarruf > 0 ? `✨ Etiket Fiyatına Göre Toplam İndirim: ${toplamTasarruf.toFixed(2)} TL` : "";
    }

    const firsatlar = tumUrunler.filter(u => u.karar_rozeti.includes("🟢") || u.karar_rozeti.includes("🎯"));
    const pahalilar = tumUrunler.filter(u => u.karar_rozeti.includes("🔴"));
    const enYuksekSkorlu = [...tumUrunler].sort((a, b) => b.fiyat_guven_skoru - a.fiyat_guven_skoru)[0];

    let mesajParcalari = [];

    if (firsatlar.length > 0) {
        mesajParcalari.push(`🟢 <strong>${firsatlar.length} ürün</strong> şu an dip fiyat veya hedef aralığında (${firsatlar.map(f => f.ad.slice(0, 28) + (f.ad.length > 28 ? "..." : "")).join(", ")}).`);
    } else if (enYuksekSkorlu) {
        mesajParcalari.push(`⭐ Takip listendeki en yüksek fiyat/güven skoruna sahip ürün <strong>${enYuksekSkorlu.ad}</strong> (${enYuksekSkorlu.fiyat_guven_skoru}/100 puan).`);
    }

    const hedef = parseFloat(document.getElementById("hedefButceInput").value);
    if (!isNaN(hedef) && hedef > 0 && mevcutToplamMaliyet > hedef && seciliUrunler.length > 1) {
        const fazlalik = mevcutToplamMaliyet - hedef;
        const cikarilacakAday = [...seciliUrunler].sort((a, b) => a.fiyat_guven_skoru - b.fiyat_guven_skoru)[0];
        mesajParcalari.push(`💡 <strong>Bütçe Önerisi:</strong> Limitini <strong>${fazlalik.toFixed(0)} TL</strong> aşıyorsun. Skoru en düşük olan <em>"${cikarilacakAday.ad.slice(0, 30)}..."</em> ürününün sepet işaretini kaldırırsan bütçeni dengeleyebilirsin.`);
    } else if (pahalilar.length > 0) {
        mesajParcalari.push(`⏳ <strong>${pahalilar.length} ürün</strong> ortalamanın üzerinde seyrediyor; bunlar için indirim beklemen önerilir.`);
    }

    ozetEl.innerHTML = mesajParcalari.join("<br>");
}

function listeyiRenderEt() {
    const liste = document.getElementById("urunListesi");
    liste.innerHTML = "";

    if (tumUrunler.length === 0) {
        liste.innerHTML = "<p style='color:#94a3b8;'>Henüz takip edilen ürün yok. Yukarıdan ilk ürününü ekle!</p>";
        return;
    }

    const arama = (document.getElementById("aramaKutusu")?.value || "").toLowerCase().trim();
    const siteFiltre = document.getElementById("siteFiltresi")?.value || "HEPSI";
    const durumFiltre = document.getElementById("durumFiltresi")?.value || "HEPSI";
    const siralama = document.getElementById("siralamaSecimi")?.value || "VARSAYILAN";

    let filtrelenmis = tumUrunler.filter(u => {
        if (arama && !u.ad.toLowerCase().includes(arama)) return false;
        if (siteFiltre !== "HEPSI" && u.site !== siteFiltre) return false;
        if (durumFiltre === "FIRSAT" && !u.karar_rozeti.includes("🟢") && !u.karar_rozeti.includes("🎯")) return false;
        if (durumFiltre === "NORMAL" && !u.karar_rozeti.includes("🟡")) return false;
        if (durumFiltre === "PAHALI" && !u.karar_rozeti.includes("🔴")) return false;
        return true;
    });

    if (siralama === "FIYAT_ARTAN") {
        filtrelenmis.sort((a, b) => a.net_maliyet - b.net_maliyet);
    } else if (siralama === "FIYAT_AZALAN") {
        filtrelenmis.sort((a, b) => b.net_maliyet - a.net_maliyet);
    } else if (siralama === "INDIRIM") {
        filtrelenmis.sort((a, b) => {
            const indA = a.etiket_fiyati > a.fiyat ? (a.etiket_fiyati - a.fiyat) / a.etiket_fiyati : 0;
            const indB = b.etiket_fiyati > b.fiyat ? (b.etiket_fiyati - b.fiyat) / b.etiket_fiyati : 0;
            return indB - indA;
        });
    } else if (siralama === "SKOR") {
        filtrelenmis.sort((a, b) => b.fiyat_guven_skoru - a.fiyat_guven_skoru);
    }

    if (filtrelenmis.length === 0) {
        liste.innerHTML = "<p style='color:#94a3b8;'>Arama ve filtre kriterlerinize uygun ürün bulunamadı.</p>";
        return;
    }

    filtrelenmis.forEach(urun => {
        const kart = document.createElement("div");
        kart.className = "card";
        const sepetteSecili = seciliUrunIdleri.has(urun.id);
        if (!sepetteSecili) {
            kart.style.opacity = "0.6";
        }

        let indirimHtml = "";
        const eskiFiyat = urun.etiket_fiyati || urun.ilk_fiyat || 0;
        if (eskiFiyat > urun.fiyat) {
            const indirimOrani = Math.round(((eskiFiyat - urun.fiyat) / eskiFiyat) * 100);
            indirimHtml = `
                <div style="display:flex; align-items:center; gap:8px; margin-bottom:4px;">
                    <span style="text-decoration:line-through; color:#64748b; font-size:0.9rem;">${eskiFiyat.toFixed(2)} TL</span>
                    <span style="background:rgba(16,185,129,0.2); color:#34d399; border:1px solid rgba(52,211,153,0.35); padding:2px 8px; border-radius:6px; font-size:0.75rem; font-weight:700;">%${indirimOrani} İndirim</span>
                </div>
            `;
        }

        const notBadge = urun.teslimat_notu
            ? `<div style="background:rgba(245,158,11,0.14); color:#fcd34d; border:1px solid rgba(252,211,77,0.3); padding:6px 10px; border-radius:8px; font-size:0.8rem; margin-bottom:10px;">📝 <strong>Not / Kupon:</strong> ${urun.teslimat_notu}</div>`
            : "";

        const linkButonu = urun.link && urun.link.startsWith("http")
            ? `<a href="${urun.link}" target="_blank" style="text-decoration:none; background:rgba(34,211,238,0.14); color:#67e8f9; border:1px solid rgba(34,211,238,0.35); padding:8px 11px; border-radius:10px; font-size:0.82rem; font-weight:700; display:inline-flex; align-items:center; gap:4px;">🔗 Ürüne Git</a>`
            : "";

        kart.innerHTML = `
            <div>
                <div class="card-header">
                    <div style="display:flex; gap:6px; align-items:center; flex-wrap:wrap;">
                        <label style="display:inline-flex; align-items:center; gap:5px; cursor:pointer; background:rgba(30,41,59,0.8); border:1px solid rgba(148,163,184,0.2); padding:4px 8px; border-radius:8px; font-size:0.76rem; font-weight:600; color:#cbd5e1;" title="Sepet toplamına dahil et">
                            <input type="checkbox" style="width:auto;" ${sepetteSecili ? "checked" : ""} onchange="sepetSecimiDegisti(${urun.id}, this.checked)">
                            Sepete Dahil
                        </label>
                        <span class="site-tag">${urun.site}</span>
                        <span class="score-tag">⭐ ${urun.fiyat_guven_skoru}/100</span>
                    </div>
                    <button onclick="urunSil(${urun.id})" title="Takip listesinden çıkar" style="background:rgba(239,68,68,0.18); color:#f87171; border:1px solid rgba(248,113,113,0.3); padding:4px 9px; border-radius:8px; cursor:pointer; font-size:0.78rem; font-weight:700;">
                        🗑️ Sil
                    </button>
                </div>
                <h4>${urun.ad}</h4>
                ${notBadge}
                <div class="price-box">
                    ${indirimHtml}
                    <div class="net-price">${urun.net_maliyet.toFixed(2)} TL <small style="font-size:0.75rem; font-weight:normal;">(Kargo Dahil)</small></div>
                    <div class="price-details">
                        Kargo: +${urun.kargo} TL | Satıcı Puanı: ${urun.satici_puani}/10
                    </div>
                </div>
                <div class="decision-box">
                    <span class="decision-badge">${urun.karar_rozeti}</span>
                    <span>${urun.karar_aciklama}</span>
                </div>

                <div style="background:rgba(99,102,241,0.1); padding:10px; border-radius:12px; margin-bottom:10px; border:1px solid rgba(99,102,241,0.25);">
                    <label style="font-size:0.78rem; font-weight:700; color:#a5b4fc; display:block; margin-bottom:6px;">
                        🎯 Kaç TL aralığında fiyat olsun istersiniz?
                    </label>
                    <div style="display:flex; gap:6px; align-items:center;">
                        <input type="number" id="min-${urun.id}" value="${urun.min_hedef}" placeholder="Min TL" style="padding:6px; font-size:0.84rem;">
                        <span style="color:#64748b;">-</span>
                        <input type="number" id="max-${urun.id}" value="${urun.max_hedef}" placeholder="Max TL" style="padding:6px; font-size:0.84rem;">
                        <button onclick="aralikKaydet(${urun.id})" style="background:#6366f1; color:white; border:none; padding:7px 11px; border-radius:8px; cursor:pointer; font-size:0.8rem; font-weight:700;">
                            Kaydet
                        </button>
                    </div>
                </div>

                <div id="duzenleKutusu-${urun.id}" style="display:none; background:rgba(245,158,11,0.1); padding:10px; border-radius:12px; margin-bottom:10px; border:1px solid rgba(252,211,77,0.28);">
                    <label style="font-size:0.78rem; font-weight:700; color:#fcd34d; display:block; margin-bottom:5px;">
                        ✏️ Kuponlu Yeni Fiyat & Kişisel Not
                    </label>
                    <div style="display:flex; flex-direction:column; gap:6px;">
                        <input type="number" step="0.01" id="yeniFiyat-${urun.id}" value="${urun.fiyat}" placeholder="Yeni ürün fiyatı (TL)" style="padding:6px; font-size:0.84rem;">
                        <input type="text" id="yeniNot-${urun.id}" value="${urun.teslimat_notu}" placeholder="Örn: Sepette 100 TL kupon var" style="padding:6px; font-size:0.84rem;">
                        <button onclick="hizliGuncelleKaydet(${urun.id})" style="background:#d97706; color:white; border:none; padding:7px 10px; border-radius:8px; cursor:pointer; font-size:0.8rem; font-weight:700;">
                            Güncelle
                        </button>
                    </div>
                </div>
            </div>

            <div class="card-actions" style="flex-wrap:wrap; gap:6px;">
                ${linkButonu}
                <button class="btn-outline" onclick="duzenleAcKapat(${urun.id})">✏️ Kupon/Not</button>
                <button class="btn-outline" onclick="grafikAc(${urun.id})">📈 Grafik</button>
                <button class="btn-outline" onclick="benzerUrunleriGoster(${urun.id})">🔍 Benzerler</button>
            </div>
        `;
        liste.appendChild(kart);
    });
}

function duzenleAcKapat(urunId) {
    const kutu = document.getElementById(`duzenleKutusu-${urunId}`);
    if (!kutu) return;
    kutu.style.display = kutu.style.display === "none" ? "block" : "none";
}

function hizliGuncelleKaydet(urunId) {
    const yeniFiyat = parseFloat(document.getElementById(`yeniFiyat-${urunId}`).value);
    const yeniNot = document.getElementById(`yeniNot-${urunId}`).value.trim();
    if (isNaN(yeniFiyat) || yeniFiyat <= 0) return;

    tumUrunler = tumUrunler.map(u => {
        if (u.id !== urunId) return u;
        const guncelNet = Number((yeniFiyat + (parseFloat(u.kargo) || 0)).toFixed(2));
        const yeniGecmis = [
            ...(Array.isArray(u.gecmis) ? u.gecmis : []),
            { tarih: new Date().toLocaleDateString("tr-TR"), fiyat: guncelNet }
        ].slice(-20);

        return urunAnalizMetrikleriniHesapla({
            ...u,
            fiyat: yeniFiyat,
            teslimat_notu: yeniNot,
            gecmis: yeniGecmis
        });
    });

    kisiselUrunleriYaz(tumUrunler);
    urunleriYukle();
}

function urunSil(urunId) {
    tumUrunler = tumUrunler.filter(u => u.id !== urunId);
    seciliUrunIdleri.delete(urunId);
    kisiselUrunleriYaz(tumUrun
