const API_URL = window.location.hostname === "127.0.0.1" || window.location.hostname === "localhost"
    ? "http://127.0.0.1:8080"
    : "https://uruntakip-bdv7.onrender.com";

const SUPABASE_URL = "https://pirwfmvyxestdppisgwn.supabase.co";
const SUPABASE_ANON_KEY = "sb_publishable_2iXzNMLK_dYC2BEhG0O_UQ_9k-0KazS";

const supabaseClient = (window.supabase && SUPABASE_URL && !SUPABASE_ANON_KEY.startsWith("BURAYA_"))
    ? window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY)
    : null;

let mevcutToplamMaliyet = 0;
let tumUrunler = [];
let seciliUrunIdleri = new Set();
let aktifGrafik = null;
let sonCekilenAdreseKargo = 0;
let bildirilenHedefDurumlari = new Set();
let otomatikVeriCekildiMi = false;
let sonBenzerOneriler = [];
let aktifKullaniciId = null;

document.addEventListener("DOMContentLoaded", async () => {
    takimyildizBaslat();
    bildirimButonuDurumunuGuncelle();
    ekleButonuDurumunuGuncelle(false);

    const kayitliButce = localStorage.getItem("kullaniciHedefButce");
    if (kayitliButce) {
        const hedefInput = document.getElementById("hedefButceInput");
        if (hedefInput) hedefInput.value = kayitliButce;
    }

    const formEl = document.getElementById("urunForm");
    if (formEl) {
        formEl.addEventListener("input", () => {
            if (!otomatikVeriCekildiMi) {
                const adVal = (document.getElementById("ad")?.value || "").trim();
                const fiyatVal = parseFloat(document.getElementById("fiyat")?.value || "0");
                ekleButonuDurumunuGuncelle(adVal.length > 1 && fiyatVal > 0);
            }
        });
    }

    const linkInputEl = document.getElementById("link");
    if (linkInputEl) {
        linkInputEl.addEventListener("input", () => {
            otomatikVeriCekildiMi = false;
            ekleButonuDurumunuGuncelle(false);

            const tahmin = linktenBilgiCikar(linkInputEl.value);
            if (tahmin.site && document.getElementById("site")) document.getElementById("site").value = tahmin.site;
            if (tahmin.ad && document.getElementById("ad")) document.getElementById("ad").value = tahmin.ad;
        });
    }

    filtreCubuguOlustur();
    await oturumHazirlaVeYukle();
});

async function oturumHazirlaVeYukle() {
    if (!supabaseClient) {
        console.warn("Supabase istemcisi başlatılamadı; SUPABASE_ANON_KEY değerini kontrol et.");
        listeyiRenderEt();
        return;
    }

    try {
        const { data: sessionData } = await supabaseClient.auth.getSession();
        let userId = sessionData?.session?.user?.id || null;

        if (!userId) {
            const { data: signInData, error: signInError } = await supabaseClient.auth.signInAnonymously();
            if (signInError) {
                console.error("Anonim oturum açılamadı:", signInError.message);
                listeyiRenderEt();
                return;
            }
            userId = signInData?.user?.id || null;
        }

        aktifKullaniciId = userId;
        await urunleriYukle();
    } catch (err) {
        console.error("Oturum hazırlama hatası:", err);
        listeyiRenderEt();
    }
}

function ekleButonuDurumunuGuncelle(aktifMi) {
    const formEl = document.getElementById("urunForm");
    if (!formEl) return;
    const submitBtn = formEl.querySelector('button[type="submit"]');
    if (!submitBtn) return;

    submitBtn.disabled = !aktifMi;
    submitBtn.style.opacity = aktifMi ? "1" : "0.45";
    submitBtn.style.cursor = aktifMi ? "pointer" : "not-allowed";
    submitBtn.title = aktifMi
        ? "Ürünü takip listesine ekle"
        : "Önce '⚡ Bilgileri Otomatik Getir' ile verileri çekin";
}

function urunAnalizMetrikleriniHesapla(urun) {
    const fiyat = Math.max(0, parseFloat(urun.fiyat) || 0);
    const kargo = Math.max(0, parseFloat(urun.kargo) || 0);
    const netMaliyet = Number((fiyat + kargo).toFixed(2));
    const saticiPuani = Math.min(10, Math.max(1, parseFloat(urun.satici_puani) || 9.0));
    const minHedef = Math.max(0, parseFloat(urun.min_hedef) || 0);
    const maxHedef = Math.max(0, parseFloat(urun.max_hedef) || 0);
    const etiketFiyati = Math.max(0, parseFloat(urun.etiket_fiyati) || parseFloat(urun.ilk_fiyat) || 0);

    let gecmis = [];
    if (Array.isArray(urun.gecmis)) {
        gecmis = urun.gecmis;
    } else if (typeof urun.gecmis === "string") {
        try {
            const parsed = JSON.parse(urun.gecmis);
            if (Array.isArray(parsed)) gecmis = parsed;
        } catch {}
    }

    if (gecmis.length === 0) {
        gecmis = [{ tarih: new Date().toLocaleDateString("tr-TR"), fiyat: netMaliyet }];
    }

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
    if (!supabaseClient || !aktifKullaniciId) {
        listeyiRenderEt();
        return;
    }

    const ilkYukleme = tumUrunler.length === 0;

    try {
        const { data, error } = await supabaseClient
            .from("urunler")
            .select("*")
            .eq("user_id", aktifKullaniciId)
            .order("created_at", { ascending: false });

        if (error) {
            console.error("Ürünler çekilemedi:", error.message);
            return;
        }

        tumUrunler = (data || []).map(urunAnalizMetrikleriniHesapla);

        if (ilkYukleme) {
            seciliUrunIdleri = new Set(tumUrunler.map(u => String(u.id)));
        } else {
            const gecerliIdler = new Set(tumUrunler.map(u => String(u.id)));
            seciliUrunIdleri.forEach(id => {
                if (!gecerliIdler.has(String(id))) seciliUrunIdleri.delete(id);
            });
        }

        siteFiltreSecenekleriniGuncelle();
        sepetToplaminiHesapla();
        listeyiRenderEt();
        hedefFiyatAlarmlariniKontrolEt();
    } catch (err) {
        console.error("Veritabanı okuma hatası:", err);
    }
}

function sepetSecimiDegisti(urunId, isChecked) {
    const anahtar = String(urunId);
    if (isChecked) {
        seciliUrunIdleri.add(anahtar);
    } else {
        seciliUrunIdleri.delete(anahtar);
    }
    sepetToplaminiHesapla();
    listeyiRenderEt();
}

function sepetToplaminiHesapla() {
    mevcutToplamMaliyet = tumUrunler
        .filter(u => seciliUrunIdleri.has(String(u.id)))
        .reduce((acc, u) => acc + u.net_maliyet, 0);

    const toplamEl = document.getElementById("toplamMaliyet");
    if (toplamEl) toplamEl.innerText = `${mevcutToplamMaliyet.toFixed(2)} TL`;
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

    const seciliUrunler = tumUrunler.filter(u => seciliUrunIdleri.has(String(u.id)));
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

    const hedef = parseFloat(document.getElementById("hedefButceInput")?.value);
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
    if (!liste) return;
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
        const sepetteSecili = seciliUrunIdleri.has(String(urun.id));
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
            ? `<a href="${urun.link}" target="_blank" rel="noopener noreferrer" style="text-decoration:none; background:rgba(34,211,238,0.14); color:#67e8f9; border:1px solid rgba(34,211,238,0.35); padding:8px 11px; border-radius:10px; font-size:0.82rem; font-weight:700; display:inline-flex; align-items:center; gap:4px;">🔗 Ürüne Git</a>`
            : "";

        kart.innerHTML = `
            <div>
                <div class="card-header">
                    <div style="display:flex; gap:6px; align-items:center; flex-wrap:wrap;">
                        <label style="display:inline-flex; align-items:center; gap:5px; cursor:pointer; background:rgba(30,41,59,0.8); border:1px solid rgba(148,163,184,0.2); padding:4px 8px; border-radius:8px; font-size:0.76rem; font-weight:600; color:#cbd5e1;" title="Sepet toplamına dahil et">
                            <input type="checkbox" style="width:auto;" ${sepetteSecili ? "checked" : ""} onchange="sepetSecimiDegisti('${urun.id}', this.checked)">
                            Sepete Dahil
                        </label>
                        <span class="site-tag">${urun.site}</span>
                        <span class="score-tag">⭐ ${urun.fiyat_guven_skoru}/100</span>
                    </div>
                    <button onclick="urunSil('${urun.id}')" title="Takip listesinden çıkar" style="background:rgba(239,68,68,0.18); color:#f87171; border:1px solid rgba(248,113,113,0.3); padding:4px 9px; border-radius:8px; cursor:pointer; font-size:0.78rem; font-weight:700;">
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
                        <button onclick="aralikKaydet('${urun.id}')" style="background:#6366f1; color:white; border:none; padding:7px 11px; border-radius:8px; cursor:pointer; font-size:0.8rem; font-weight:700;">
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
                        <button onclick="hizliGuncelleKaydet('${urun.id}')" style="background:#d97706; color:white; border:none; padding:7px 10px; border-radius:8px; cursor:pointer; font-size:0.8rem; font-weight:700;">
                            Güncelle
                        </button>
                    </div>
                </div>
            </div>

            <div>
                <div class="card-actions" style="flex-wrap:wrap; gap:6px;">
                    ${linkButonu}
                    <button type="button" class="btn-outline" onclick="duzenleAcKapat('${urun.id}')">✏️ Kupon/Not</button>
                    <button type="button" class="btn-outline" onclick="grafikAc('${urun.id}')">📈 Grafik</button>
                </div>

                <div style="margin-top:10px; padding-top:8px; border-top:1px solid rgba(148,163,184,0.14);">
                    <div id="benzerSatirBtn-${urun.id}" onclick="kartAltBenzerAcKapat('${urun.id}')" style="display:flex; justify-content:space-between; align-items:center; padding:6px 4px; cursor:pointer; font-size:0.78rem; color:#94a3b8; font-weight:600; user-select:none;">
                        <span>🔍 Benzer ürünleri göster</span>
                        <span id="benzerSatirOk-${urun.id}">▾</span>
                    </div>
                    <div id="kartBenzerKutusu-${urun.id}" style="display:none; margin-top:6px; flex-direction:column; gap:5px;"></div>
                </div>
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

async function hizliGuncelleKaydet(urunId) {
    const yeniFiyat = parseFloat(document.getElementById(`yeniFiyat-${urunId}`)?.value);
    const yeniNot = document.getElementById(`yeniNot-${urunId}`)?.value.trim() || "";
    if (isNaN(yeniFiyat) || yeniFiyat <= 0 || !supabaseClient || !aktifKullaniciId) return;

    const mevcut = tumUrunler.find(u => String(u.id) === String(urunId));
    if (!mevcut) return;

    const guncelNet = Number((yeniFiyat + (parseFloat(mevcut.kargo) || 0)).toFixed(2));
    const yeniGecmis = [
        ...(Array.isArray(mevcut.gecmis) ? mevcut.gecmis : []),
        { tarih: new Date().toLocaleDateString("tr-TR"), fiyat: guncelNet }
    ].slice(-20);

    const { error } = await supabaseClient
        .from("urunler")
        .update({
            fiyat: yeniFiyat,
            teslimat_notu: yeniNot,
            gecmis: yeniGecmis
        })
        .eq("id", urunId)
        .eq("user_id", aktifKullaniciId);

    if (!error) {
        await urunleriYukle();
    }
}

async function urunSil(urunId) {
    if (!supabaseClient || !aktifKullaniciId) return;

    const { error } = await supabaseClient
        .from("urunler")
        .delete()
        .eq("id", urunId)
        .eq("user_id", aktifKullaniciId);

    if (!error) {
        seciliUrunIdleri.delete(String(urunId));
        await urunleriYukle();
    }
}

function butceKaydet() {
    const deger = document.getElementById("hedefButceInput")?.value;
    if (deger) {
        localStorage.setItem("kullaniciHedefButce", deger);
    } else {
        localStorage.removeItem("kullaniciHedefButce");
    }
    butceKontrolEt();
    akilliOzetGuncelle();
}

function butceKontrolEt() {
    const inputVal = document.getElementById("hedefButceInput")?.value;
    const hedef = parseFloat(inputVal);
    const rozet = document.getElementById("butceDurumRozeti");
    const halka = document.getElementById("butceHalkasi");
    const yuzdeText = document.getElementById("butceYuzdeText");
    const cevre = 314.16;

    if (!rozet) return;

    if (!inputVal || isNaN(hedef) || hedef <= 0) {
        rozet.className = "badge badge-normal";
        rozet.innerText = "Hedef Bütçe Girilmedi";
        if (halka) halka.style.strokeDashoffset = cevre;
        if (yuzdeText) yuzdeText.innerText = "%0";
        return;
    }

    const oran = Math.min((mevcutToplamMaliyet / hedef) * 100, 100);
    const gercekYuzde = Math.round((mevcutToplamMaliyet / hedef) * 100);
    if (halka) {
        halka.style.strokeDashoffset = cevre - (cevre * oran) / 100;
        halka.style.stroke = mevcutToplamMaliyet > hedef ? "#f87171" : "#22d3ee";
    }
    if (yuzdeText) {
        yuzdeText.innerText = `%${gercekYuzde}`;
    }

    if (mevcutToplamMaliyet === 0) {
        rozet.className = "badge badge-normal";
        rozet.innerText = `Seçili Ürün Yok (Limit: ${hedef.toFixed(0)} TL)`;
    } else if (mevcutToplamMaliyet <= hedef) {
        rozet.className = "badge badge-ok";
        rozet.innerText = `🟢 Uygun (+${(hedef - mevcutToplamMaliyet).toFixed(0)} TL Kârda)`;
    } else {
        rozet.className = "badge badge-warn";
        rozet.innerText = `🔴 Limit Aşıldı (+${(mevcutToplamMaliyet - hedef).toFixed(0)} TL)`;
    }
}

async function veritabaninaUrunEkle(kayitObjesi) {
    if (!supabaseClient || !aktifKullaniciId) {
        toastGoster("Veritabanı bağlantısı henüz hazır değil.");
        return null;
    }

    const { data, error } = await supabaseClient
        .from("urunler")
        .insert([{
            user_id: aktifKullaniciId,
            ad: kayitObjesi.ad,
            site: kayitObjesi.site,
            link: kayitObjesi.link || "",
            etiket_fiyati: kayitObjesi.etiket_fiyati || 0,
            fiyat: kayitObjesi.fiyat || 0,
            kargo: kayitObjesi.kargo || 0,
            satici_puani: kayitObjesi.satici_puani || 9.0,
            min_hedef: kayitObjesi.min_hedef || 0,
            max_hedef: kayitObjesi.max_hedef || 0,
            teslimat_notu: kayitObjesi.teslimat_notu || "",
            gecmis: kayitObjesi.gecmis || []
        }])
        .select()
        .single();

    if (error) {
        console.error("Ürün eklenemedi:", error.message);
        toastGoster("Ürün veritabanına kaydedilirken hata oluştu.");
        return null;
    }

    return data;
}

const urunFormEl = document.getElementById("urunForm");
if (urunFormEl) {
    urunFormEl.addEventListener("submit", async (e) => {
        e.preventDefault();
        const eskiFiyatEl = document.getElementById("etiket_fiyati") || document.getElementById("ilk_fiyat") || document.getElementById("ilkFiyat");
        const eskiFiyatVal = eskiFiyatEl && eskiFiyatEl.value ? parseFloat(eskiFiyatEl.value) : 0;
        const fiyatVal = parseFloat(document.getElementById("fiyat")?.value) || 0;
        const kargoVal = parseFloat(document.getElementById("kargo")?.value) || 0;
        const puanVal = parseFloat(document.getElementById("satici_puani")?.value) || 9.0;

        const eklenen = await veritabaninaUrunEkle({
            ad: document.getElementById("ad")?.value.trim() || "",
            site: document.getElementById("site")?.value.trim() || "",
            link: document.getElementById("link")?.value.trim() || "",
            etiket_fiyati: eskiFiyatVal,
            fiyat: fiyatVal,
            kargo: kargoVal,
            satici_puani: puanVal,
            min_hedef: 0,
            max_hedef: 0,
            teslimat_notu: "",
            gecmis: [{ tarih: new Date().toLocaleDateString("tr-TR"), fiyat: Number((fiyatVal + kargoVal).toFixed(2)) }]
        });

        if (eklenen?.id) {
            seciliUrunIdleri.add(String(eklenen.id));
        }

        e.target.reset();
        otomatikVeriCekildiMi = false;
        ekleButonuDurumunuGuncelle(false);
        const durumEl = document.getElementById("scraperDurum");
        if (durumEl) durumEl.innerText = "";
        await urunleriYukle();
    });
}

async function aralikKaydet(urunId) {
    if (!supabaseClient || !aktifKullaniciId) return;
    const minVal = parseFloat(document.getElementById(`min-${urunId}`)?.value) || 0;
    const maxVal = parseFloat(document.getElementById(`max-${urunId}`)?.value) || 0;

    const { error } = await supabaseClient
        .from("urunler")
        .update({ min_hedef: minVal, max_hedef: maxVal })
        .eq("id", urunId)
        .eq("user_id", aktifKullaniciId);

    if (!error) {
        await urunleriYukle();
    }
}

async function benzerUrunuListeyeEkle(index) {
    const item = sonBenzerOneriler[index];
    if (!item) return;

    const fiyatVal = parseFloat(item.fiyat) || 0;
    const eklenen = await veritabaninaUrunEkle({
        ad: (item.ad || "Benzer Ürün").trim(),
        site: (item.site || "Mağaza").trim(),
        link: (item.link || "").trim(),
        etiket_fiyati: 0,
        fiyat: fiyatVal,
        kargo: 0,
        satici_puani: 9.0,
        min_hedef: 0,
        max_hedef: 0,
        teslimat_notu: "Benzer ürün önerilerinden eklendi",
        gecmis: [{ tarih: new Date().toLocaleDateString("tr-TR"), fiyat: fiyatVal }]
    });

    if (eklenen?.id) {
        seciliUrunIdleri.add(String(eklenen.id));
        await urunleriYukle();
        toastGoster(`<strong>${eklenen.ad}</strong> takip listene eklendi!`);
    }
}

function magazaAramaUrlOlustur(siteAdi = "", urunAdi = "") {
    const q = encodeURIComponent(urunAdi.trim());
    const s = siteAdi.toLowerCase().trim();

    if (s.includes("trendyol")) return `https://www.trendyol.com/sr?q=${q}`;
    if (s.includes("hepsiburada")) return `https://www.hepsiburada.com/ara?q=${q}`;
    if (s.includes("n11")) return `https://www.n11.com/arama?q=${q}`;
    if (s.includes("amazon")) return `https://www.amazon.com.tr/s?k=${q}`;
    if (s.includes("bkm")) return `https://www.bkmkitap.com/arama?q=${q}`;
    if (s.includes("kitapyurdu")) return `https://www.kitapyurdu.com/index.php?route=product/search&filter_name=${q}`;
    if (s.includes("d&r") || s === "dr") return `https://www.dr.com.tr/search?q=${q}`;
    if (s.includes("gratis")) return `https://www.gratis.com/search?q=${q}`;
    if (s.includes("watsons")) return `https://www.watsons.com.tr/search?text=${q}`;
    if (s.includes("sephora")) return `https://www.sephora.com.tr/search?q=${q}`;
    if (s.includes("teknosa")) return `https://www.teknosa.com/arama/?s=${q}`;
    if (s.includes("mediamarkt")) return `https://www.mediamarkt.com.tr/tr/search.html?query=${q}`;
    if (s.includes("vatan")) return `https://www.vatanbilgisayar.com/arama/${q}/`;
    if (s.includes("boyner")) return `https://www.boyner.com.tr/search?q=${q}`;
    if (s.includes("lc")) return `https://www.lcw.com/tr-TR/TR/arama?q=${q}`;
    if (s.includes("defacto")) return `https://www.defacto.com.tr/arama?q=${q}`;
    if (s.includes("koton")) return `https://www.koton.com/list/?search_text=${q}`;
    if (s.includes("mavi")) return `https://www.mavi.com/search?text=${q}`;
    if (s.includes("ikea")) return `https://www.ikea.com.tr/arama?k=${q}`;
    if (s.includes("cimri")) return `https://www.cimri.com/arama?q=${q}`;
    if (s.includes("akakce") || s.includes("akakçe")) return `https://www.akakce.com/arama/?q=${q}`;

    return `https://www.cimri.com/arama?q=${encodeURIComponent(`${siteAdi} ${urunAdi}`.trim())}`;
}

function dogrudanUrunLinkiHazirla(hamLink, urunAdi = "", siteAdi = "") {
    if (hamLink && typeof hamLink === "string" && hamLink.trim().startsWith("http")) {
        const temiz = hamLink.trim();
        try {
            const urlObj = new URL(temiz);
            const host = urlObj.hostname.toLowerCase();

            if (host.includes("google.") && urlObj.pathname === "/url") {
                const hedef = urlObj.searchParams.get("q") || urlObj.searchParams.get("url");
                if (hedef && hedef.startsWith("http") && !hedef.includes("google.")) {
                    return hedef;
                }
            }

            if (!host.includes("google.")) {
                return temiz;
            }
        } catch {}
    }

    return magazaAramaUrlOlustur(siteAdi, urunAdi);
}

async function kartAltBenzerAcKapat(urunId) {
    const kutu = document.getElementById(`kartBenzerKutusu-${urunId}`);
    const okEl = document.getElementById(`benzerSatirOk-${urunId}`);
    if (!kutu) return;

    if (kutu.style.display === "flex") {
        kutu.style.display = "none";
        if (okEl) okEl.innerText = "▾";
        return;
    }

    const urun = tumUrunler.find(u => String(u.id) === String(urunId));
    if (!urun) return;

    const minVal = parseFloat(document.getElementById(`min-${urunId}`)?.value) || 0;
    const maxVal = parseFloat(document.getElementById(`max-${urunId}`)?.value) || 10000;

    kutu.style.display = "flex";
    if (okEl) okEl.innerText = "▴";
    kutu.innerHTML = "<div style='font-size:0.75rem; color:#94a3b8; padding:4px;'>⏳ Aranıyor...</div>";

    try {
        const res = await fetch(`${API_URL}/benzer-urunler?ad=${encodeURIComponent(urun.ad)}&min_fiyat=${minVal}&max_fiyat=${maxVal}`);
        const data = await res.json();
        const oneriler = Array.isArray(data.oneriler) ? data.oneriler : [];

        kutu.innerHTML = "";
        if (oneriler.length === 0) {
            kutu.innerHTML = "<div style='font-size:0.75rem; color:#94a3b8; padding:4px;'>Benzer ürün bulunamadı.</div>";
            return;
        }

        oneriler.forEach(item => {
            const temizLink = dogrudanUrunLinkiHazirla(item.link, item.ad, item.site);
            const kayitItem = { ...item, link: temizLink };
            const idx = sonBenzerOneriler.length;
            sonBenzerOneriler.push(kayitItem);

            const satir = document.createElement("div");
            satir.style = "display:flex; justify-content:space-between; align-items:center; gap:8px; padding:6px 8px; border-radius:7px; background:rgba(15,23,42,0.7); border:1px solid rgba(148,163,184,0.14); font-size:0.75rem;";
            satir.innerHTML = `
                <a href="${temizLink}" target="_blank" rel="noopener noreferrer" style="flex:1; min-width:0; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; color:#e2e8f0; text-decoration:none;" title="Ürüne git">
                    <strong style="color:#a5b4fc;">${item.site || "Mağaza"}:</strong> ${item.ad}
                </a>
                <div style="display:flex; align-items:center; gap:6px; flex-shrink:0;">
                    <span style="color:#34d399; font-weight:700;">${Number(item.fiyat).toFixed(2)} TL</span>
                    <a href="${temizLink}" target="_blank" rel="noopener noreferrer" style="color:#67e8f9; text-decoration:none; font-weight:700;" title="Mağazada aç">↗</a>
                    <button type="button" onclick="benzerUrunuListeyeEkle(${idx})" style="background:#10b981; color:#fff; border:none; padding:3px 6px; border-radius:5px; cursor:pointer; font-size:0.7rem; font-weight:700;">+ Ekle</button>
                </div>
            `;
            kutu.appendChild(satir);
        });
    } catch (err) {
        kutu.innerHTML = "<div style='font-size:0.75rem; color:#f87171; padding:4px;'>Benzer ürünler çekilemedi.</div>";
    }
}

function grafikAc(urunId) {
    const urun = tumUrunler.find(u => String(u.id) === String(urunId));
    if (!urun) {
        toastGoster("Ürün verisi bulunamadı.");
        return;
    }

    const modalEl = document.getElementById("grafikModal");
    const baslikEl = document.getElementById("modalBaslik");
    const canvasEl = document.getElementById("fiyatGrafigi");
    if (!modalEl || !baslikEl || !canvasEl) return;

    if (typeof Chart === "undefined") {
        toastGoster("Grafik kütüphanesi yüklenemedi, sayfayı yenileyip tekrar dene.");
        return;
    }

    modalEl.style.display = "flex";
    modalEl.style.alignItems = "center";
    modalEl.style.justifyContent = "center";
    baslikEl.innerText = `${urun.ad} - Fiyat Geçmişi`;

    let noktalar = Array.isArray(urun.gecmis) && urun.gecmis.length > 0
        ? [...urun.gecmis]
        : [{ tarih: new Date().toLocaleDateString("tr-TR"), fiyat: urun.net_maliyet }];

    if (noktalar.length === 1) {
        noktalar = [
            { tarih: "Başlangıç", fiyat: noktalar[0].fiyat },
            { tarih: noktalar[0].tarih || "Güncel", fiyat: noktalar[0].fiyat }
        ];
    }

    const ctx = canvasEl.getContext("2d");
    if (aktifGrafik) {
        aktifGrafik.destroy();
        aktifGrafik = null;
    }

    aktifGrafik = new Chart(ctx, {
        type: "line",
        data: {
            labels: noktalar.map(g => g.tarih),
            datasets: [{
                label: "Net Maliyet (TL)",
                data: noktalar.map(g => Number(g.fiyat) || urun.net_maliyet),
                borderColor: "#22d3ee",
                backgroundColor: "rgba(34, 211, 238, 0.16)",
                borderWidth: 3,
                pointRadius: 5,
                pointBackgroundColor: "#6366f1",
                tension: 0.35,
                fill: true
            }]
        },
        options: {
            responsive: true,
            plugins: {
                legend: { labels: { color: "#e2e8f0" } }
            },
            scales: {
                x: { ticks: { color: "#94a3b8" }, grid: { color: "rgba(148,163,184,0.12)" } },
                y: { ticks: { color: "#94a3b8" }, grid: { color: "rgba(148,163,184,0.12)" } }
            }
        }
    });
}

function modalKapat(modalId) {
    const modalEl = document.getElementById(modalId);
    if (modalEl) modalEl.style.display = "none";
}

function teslimatDegisti() {
    const teslimatSelect = document.getElementById("teslimat_secimi");
    const kargoInput = document.getElementById("kargo");
    if (!teslimatSelect || !kargoInput) return;

    if (teslimatSelect.value === "magaza") {
        kargoInput.value = 0;
    } else {
        kargoInput.value = sonCekilenAdreseKargo;
    }
}

function linktenBilgiCikar(hamLink) {
    try {
        const parsed = new URL(hamLink.trim());
        const host = parsed.hostname.replace(/^www\./i, "").replace(/^m\./i, "");
        const anaDomain = host.split(".")[0] || "";

        const bilinenSiteler = {
            trendyol: "Trendyol",
            hepsiburada: "Hepsiburada",
            n11: "N11",
            amazon: "Amazon",
            bkmkitap: "Bkmkitap",
            gratis: "Gratis",
            watsons: "Watsons",
            boyner: "Boyner",
            lcwaikiki: "LC Waikiki",
            defacto: "DeFacto",
            koton: "Koton",
            mavi: "Mavi",
            teknosa: "Teknosa",
            vatanbilgisayar: "Vatan Bilgisayar",
            mediamarkt: "MediaMarkt",
            kitapyurdu: "Kitapyurdu",
            dr: "D&R",
            sephora: "Sephora",
            ikea: "IKEA"
        };

        const siteAdi = bilinenSiteler[anaDomain.toLowerCase()]
            || (anaDomain ? anaDomain.charAt(0).toUpperCase() + anaDomain.slice(1) : "");

        const parcalar = parsed.pathname
            .split("/")
            .filter(Boolean)
            .filter(p => !/^(p-|pd-|urun-|product-|k-|c-|marka-|s-|sr|butik|liste)/i.test(p));

        const tireliParcalar = parcalar.filter(p => p.includes("-") && !/^\d+$/.test(p));
        let adayParca = tireliParcalar.sort((a, b) => b.length - a.length)[0]
            || parcalar.find(p => !/^\d+$/.test(p) && p.length > 2)
            || "";

        adayParca = decodeURIComponent(adayParca)
            .replace(/-[a-z0-9]{2,8}-p-\d+.*$/i, "")
            .replace(/-p-\d+.*$/i, "")
            .replace(/-pm-[a-z0-9]+.*$/i, "")
            .replace(/[-_]+/g, " ")
            .replace(/\b\d{6,}\b/g, "")
            .replace(/\s+/g, " ")
            .trim();

        const baslikCase = adayParca
            ? adayParca.replace(/\S+/g, kelime => kelime.charAt(0).toLocaleUpperCase("tr-TR") + kelime.slice(1).toLocaleLowerCase("tr-TR"))
            : "";

        return { site: siteAdi, ad: baslikCase };
    } catch {
        return { site: "", ad: "" };
    }
}

async function linktenBilgiGetir() {
    const linkInput = document.getElementById("link")?.value.trim() || "";
    const durumYazisi = document.getElementById("scraperDurum");
    const btn = document.getElementById("otomatikCekBtn");

    if (!linkInput) {
        if (durumYazisi) {
            durumYazisi.style.color = "#f87171";
            durumYazisi.innerText = "Lütfen önce bir ürün linki yapıştırın.";
        }
        return;
    }

    otomatikVeriCekildiMi = false;
    ekleButonuDurumunuGuncelle(false);

    if (btn) {
        btn.disabled = true;
        btn.innerText = "⏳ Çekiliyor...";
    }
    if (durumYazisi) {
        durumYazisi.style.color = "#67e8f9";
        durumYazisi.innerText = "Sayfa analiz ediliyor, lütfen bekleyin...";
    }

    try {
        const res = await fetch(`${API_URL}/link-analiz?url=${encodeURIComponent(linkInput)}`);
        const data = await res.json();
        const linkTahmini = linktenBilgiCikar(linkInput);

        if (data.site && data.site.trim() && document.getElementById("site")) {
            document.getElementById("site").value = data.site.trim();
        } else if (linkTahmini.site && document.getElementById("site")) {
            document.getElementById("site").value = linkTahmini.site;
        }

        const gelenAd = (data.ad || "").trim();
        const engelliBaslikMi = /access denied|just a moment|güvenlik|captcha|403|forbidden|sayfa bulunamadı|trendyol\.com|hepsiburada\.com/i.test(gelenAd);
        if (gelenAd && !engelliBaslikMi && gelenAd.length > 3 && document.getElementById("ad")) {
            document.getElementById("ad").value = gelenAd;
        } else if (linkTahmini.ad && document.getElementById("ad")) {
            document.getElementById("ad").value = linkTahmini.ad;
        }

        if (data.fiyat > 0 && document.getElementById("fiyat")) {
            document.getElementById("fiyat").value = data.fiyat;
        }

        const gelenEskiFiyat = data.etiket_fiyati || data.ilk_fiyat || 0;
        const eskiFiyatKutusu = document.getElementById("etiket_fiyati");
        if (eskiFiyatKutusu) {
            eskiFiyatKutusu.value = gelenEskiFiyat > data.fiyat ? gelenEskiFiyat : "";
        }

        sonCekilenAdreseKargo = data.kargo !== undefined ? data.kargo : 0;
        if (document.getElementById("kargo")) document.getElementById("kargo").value = sonCekilenAdreseKargo;
        if (document.getElementById("satici_puani")) document.getElementById("satici_puani").value = data.satici_puani || 9.0;

        const teslimatSelect = document.getElementById("teslimat_secimi");
        if (teslimatSelect) {
            teslimatSelect.value = (data.magaza_teslim_var && sonCekilenAdreseKargo === 0) ? "magaza" : "adrese";
            teslimatDegisti();
        }

        const gecerliFiyatVar = parseFloat(document.getElementById("fiyat")?.value || "0") > 0;
        const gecerliAdVar = (document.getElementById("ad")?.value || "").trim().length > 1;

        if (data.basarili || (gecerliFiyatVar && gecerliAdVar)) {
            otomatikVeriCekildiMi = true;
            ekleButonuDurumunuGuncelle(true);
        } else {
            ekleButonuDurumunuGuncelle(false);
        }

        if (durumYazisi) {
            durumYazisi.style.color = data.basarili ? "#34d399" : "#fcd34d";
            durumYazisi.innerText = data.basarili
                ? (data.mesaj || "✅ Ürün bilgileri dolduruldu, şimdi ekleyebilirsin!")
                : "ℹ️ Bilgiler işlendi; fiyat geldiyse ekle butonu açılır, eksikse fiyatı girip ekleyebilirsin.";
        }
    } catch (err) {
        console.error("Hata detayı:", err);
        const linkTahmini = linktenBilgiCikar(linkInput);
        if (linkTahmini.site && document.getElementById("site")) document.getElementById("site").value = linkTahmini.site;
        if (linkTahmini.ad && document.getElementById("ad")) document.getElementById("ad").value = linkTahmini.ad;
        if (document.getElementById("kargo")) document.getElementById("kargo").value = 0;
        if (document.getElementById("satici_puani")) document.getElementById("satici_puani").value = 9.0;
        ekleButonuDurumunuGuncelle(false);
        if (durumYazisi) {
            durumYazisi.style.color = "#fcd34d";
            durumYazisi.innerText = "ℹ️ Otomatik fiyat çekilemedi; fiyatı girersen ekle butonu aktif olur.";
        }
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.innerText = "⚡ Bilgileri Otomatik Getir";
        }
    }
}
