// Revisa los clientes con pago próximo a vencer (o ya vencido) y manda una
// notificación push a los dispositivos registrados en J.D Perfumes.
//
// Avisa de dos cosas:
//  1. Servicios (internet, netflix, spotify...): misma lógica que la app
//     (calcularVencimientos / calcularEstadoVencimiento en index.html).
//     Los clientes ARCHIVADOS ya no avisan.
//  2. Clientes con adeudo de perfume que tienen "fecha de pago". Al tocar
//     el aviso se abre el chat de WhatsApp del cliente con el recordatorio.

const NOMBRES_SERVICIOS = { internet: 'Internet', netflix: 'Netflix', spotify: 'Spotify', otros: 'Otros' };
// Servicios que se usan en la app. Netflix, Spotify y Otros están ocultos en la
// app (index.html: SERVICIOS_ACTIVOS), así que tampoco deben avisar. Si algún
// día se vuelven a activar allá, agrégalos también aquí.
const SERVICIOS_ACTIVOS = ['internet'];
const LIMITE_DIAS = 5;          // servicios: avisar desde 5 días antes
const LIMITE_DIAS_PERFUME = 3;  // adeudos de perfume: avisar desde 3 días antes

function claveMes(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function sumarMes(fecha) {
  const dia = fecha.getDate();
  const destino = new Date(fecha.getFullYear(), fecha.getMonth() + 1, 1);
  const diasEnDestino = new Date(destino.getFullYear(), destino.getMonth() + 1, 0).getDate();
  destino.setDate(Math.min(dia, diasEnDestino));
  return destino;
}

// Si el cliente tiene fecha real del último pago (ultimoPago), vence 1 mes
// después; si no, usa el día fijo de vencimiento (diaPago) sobre el mes actual.
function calcularDiasRestantes(c, hoy) {
  let fechaVenc;
  if (c.ultimoPago) {
    fechaVenc = sumarMes(new Date(c.ultimoPago + 'T00:00:00'));
  } else if (c.diaPago) {
    const diasEnMes = new Date(hoy.getFullYear(), hoy.getMonth() + 1, 0).getDate();
    const dia = Math.min(c.diaPago, diasEnMes);
    fechaVenc = new Date(hoy.getFullYear(), hoy.getMonth(), dia);
  } else {
    return null;
  }
  return Math.round((fechaVenc - hoy) / 86400000);
}

function diasParaFechaPago(txt, hoy) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(txt || '').trim());
  if (!m) return null;
  const f = new Date(+m[1], +m[2] - 1, +m[3]);
  if (f.getFullYear() !== +m[1] || f.getMonth() !== +m[2] - 1 || f.getDate() !== +m[3]) return null;
  return Math.round((f - hoy) / 86400000);
}

function fmt(n) {
  return '$' + Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function totalAbonado(v) {
  return Math.round((v.abonos || []).reduce((s, a) => s + (a.monto || 0), 0) * 100) / 100;
}

function saldoVenta(v) {
  return v.aPagos ? Math.max(0, Math.round(((v.total || 0) - totalAbonado(v)) * 100) / 100) : 0;
}

function normalizarWhatsApp(texto) {
  const d = String(texto || '').replace(/\D/g, '');
  if (!d) return '';
  if (d.length === 10) return '52' + d;
  if (d.length >= 11 && d.length <= 15) return d;
  return '';
}

function estaEliminada(ventasEliminadas, id) {
  if (!ventasEliminadas) return false;
  if (Array.isArray(ventasEliminadas)) return ventasEliminadas.includes(id);
  return !!ventasEliminadas[id];
}

// Devuelve la lista de avisos a mandar: { clave, titulo, cuerpo, url? }
function calcularAvisos(datos, hoy) {
  const avisos = [];
  const claveReal = claveMes(hoy);
  const pagosReales = (datos.pagosMes && datos.pagosMes[claveReal]) || {};
  const data = datos.data || {};

  // 1. Servicios
  const venc = [];
  Object.entries(data).filter(([sk]) => SERVICIOS_ACTIVOS.includes(sk)).forEach(([sk, s]) => {
    (s.clientes || []).forEach((c) => {
      if (c.archivado) return; // ya canceló: no se le recuerda nada
      if (c.tipoPago !== 'mensual' || (!c.diaPago && !c.ultimoPago)) return;
      if (pagosReales[sk + ':' + c.id]) return; // ya pagó este mes
      const diff = calcularDiasRestantes(c, hoy);
      if (diff === null) return;
      if (diff <= LIMITE_DIAS) venc.push({ servicio: sk, cliente: c, diasRestantes: diff });
    });
  });
  venc.sort((a, b) => a.diasRestantes - b.diasRestantes);
  venc.forEach((v) => {
    const nombreServicio = NOMBRES_SERVICIOS[v.servicio] || v.servicio;
    const texto = v.diasRestantes < 0
      ? `Vencido hace ${Math.abs(v.diasRestantes)} día(s) — ${nombreServicio}`
      : v.diasRestantes === 0
        ? `Vence hoy — ${nombreServicio}`
        : `Vence en ${v.diasRestantes} día(s) — ${nombreServicio}`;
    avisos.push({ clave: v.servicio + ':' + v.cliente.id, titulo: v.cliente.nombre, cuerpo: texto });
  });

  // 2. Adeudos de perfume con fecha de pago
  const productos = datos.productos || [];
  const deudas = (datos.ventas || [])
    .filter((v) => v.aPagos && !estaEliminada(datos.ventasEliminadas, v.id) && saldoVenta(v) > 0 && v.fechaPago)
    .map((v) => ({ v, dias: diasParaFechaPago(v.fechaPago, hoy) }))
    .filter((x) => x.dias !== null && x.dias <= LIMITE_DIAS_PERFUME)
    .sort((a, b) => a.dias - b.dias);
  deudas.forEach(({ v, dias }) => {
    const p = productos.find((pp) => pp.id === v.productoId);
    const cuando = dias < 0
      ? `Venció hace ${Math.abs(dias)} día(s)`
      : dias === 0 ? 'Paga hoy' : `Paga en ${dias} día(s)`;
    const aviso = {
      clave: 'cobro:' + v.id,
      titulo: v.cliente || 'Cliente con adeudo',
      cuerpo: `${cuando} · debe ${fmt(saldoVenta(v))}${p ? ' de ' + p.nombre : ''}`
    };
    const num = normalizarWhatsApp(v.whatsapp);
    if (num) {
      const msg = 'Hola' + (v.cliente ? ' ' + v.cliente : '') +
        ', te escribo de JD Perfumes. Te recuerdo tu saldo pendiente de ' + fmt(saldoVenta(v)) +
        (p ? ' del frasco ' + p.nombre : '') +
        ' (llevas pagado ' + fmt(totalAbonado(v)) + ' de ' + fmt(v.total) + '). ¡Gracias!';
      aviso.url = 'https://wa.me/' + num + '?text=' + encodeURIComponent(msg);
    }
    avisos.push(aviso);
  });

  return avisos;
}

async function main() {
  const admin = require('firebase-admin');
  const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
  admin.initializeApp({ credential: admin.credential.cert(serviceAccount) });
  const db = admin.firestore();
  const ref = db.collection('jdventas').doc('principal');

  const snap = await ref.get();
  if (!snap.exists) {
    console.log('No hay datos guardados todavía en Firestore.');
    return;
  }
  const datos = snap.data();
  // Sin repetidos: un mismo dispositivo registrado dos veces recibía el aviso doble.
  const tokens = [...new Set(datos.fcmTokens || [])];
  if (tokens.length === 0) {
    console.log('No hay dispositivos registrados para notificaciones (fcmTokens vacío).');
    return;
  }

  const hoy = new Date();
  hoy.setHours(0, 0, 0, 0);
  const avisos = calcularAvisos(datos, hoy);
  if (avisos.length === 0) {
    console.log('No hay pagos próximos a vencer hoy. No se manda nada.');
    return;
  }
  console.log(`Se encontraron ${avisos.length} aviso(s). Enviando notificaciones...`);

  const invalidos = new Set();
  for (const a of avisos) {
    const mensaje = {
      notification: { title: a.titulo, body: a.cuerpo },
      tokens
    };
    if (a.url) {
      mensaje.data = { url: a.url };
      mensaje.webpush = { fcmOptions: { link: a.url } };
    }
    try {
      const respuesta = await admin.messaging().sendEachForMulticast(mensaje);
      console.log(`"${a.titulo}": ${respuesta.successCount} enviado(s), ${respuesta.failureCount} fallido(s)`);
      respuesta.responses.forEach((r, i) => {
        const code = r.error && r.error.code;
        if (code === 'messaging/registration-token-not-registered' || code === 'messaging/invalid-registration-token') {
          invalidos.add(tokens[i]);
        }
      });
    } catch (e) {
      console.error(`Error enviando notificación para "${a.titulo}":`, e.message);
    }
  }

  // Limpia los dispositivos que ya no existen (app reinstalada, etc.).
  if (invalidos.size > 0) {
    await ref.set({ fcmTokens: admin.firestore.FieldValue.arrayRemove(...invalidos) }, { merge: true });
    console.log(`Se quitaron ${invalidos.size} dispositivo(s) que ya no existen.`);
  }
}

module.exports = { calcularAvisos };

if (require.main === module) {
  main().catch((e) => {
    console.error('Error general:', e);
    process.exit(1);
  });
}
