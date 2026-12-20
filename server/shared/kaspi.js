// Общий модуль холдинга: оплата переводом на карту Kaspi по QR.
// У Kaspi нет открытого API для личных переводов, поэтому оплата подтверждается вручную:
//   1) клиент видит сумму, QR и реквизиты, переводит в приложении Kaspi;
//   2) нажимает «Я оплатил» и по желанию прикладывает скриншот чека → статус review;
//   3) админ сверяет поступление в Kaspi и подтверждает (paid) или отклоняет (failed).
// Настройки хранит сама система (их меняет админ без перевыкладки), ключи:
//   kaspi_name  — имя получателя, как его покажет Kaspi (например «Саидумар К.»)
//   kaspi_phone — номер, привязанный к Kaspi (для перевода по номеру)
//   kaspi_link  — ссылка на оплату/перевод из приложения Kaspi (из неё рисуется QR), необязательно
//   kaspi_qr    — картинка QR из приложения Kaspi (data:image/png|jpeg), необязательно, важнее ссылки
//   kzt_rate    — сколько тенге за 1 сомони (цены в системе в сомони, Kaspi принимает тенге)
const QR=require('qrcode');
const KEYS=['kaspi_name','kaspi_phone','kaspi_link','kaspi_qr','kzt_rate'];
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function validate(cfg){const out={};
  for(const k of KEYS){if(cfg[k]==null)continue;let v=String(cfg[k]).trim();
    if(k==='kaspi_qr'&&v&&!/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(v))throw new Error('kaspi_qr must be png/jpeg');
    if(k==='kaspi_qr'&&v.length>1.5e6)throw new Error('kaspi_qr too large');
    if(k==='kaspi_link'&&v&&!/^https:\/\/[^\s"'<>]+$/.test(v))throw new Error('kaspi_link must be https');
    if(k==='kzt_rate'&&v&&!(+v>0&&+v<10000))throw new Error('kzt_rate');
    if((k==='kaspi_name'||k==='kaspi_phone')&&v.length>80)throw new Error(k);
    out[k]=v}return out}
const ready=c=>!!(c.kzt_rate&&(c.kaspi_qr||c.kaspi_link||c.kaspi_phone));
const toKzt=(tjs,rate)=>Math.ceil(tjs*rate);
const payCode=ref=>ref.slice(-6).toUpperCase();
const LBL={pending:'Ждёт оплаты',review:'Оплата на проверке',paid:'Оплачено ✅',failed:'Оплата не найдена ❌'};
async function payPage({ref,title,amountTjs,cfg,status,brand='iPrint.tj'}){
  const kzt=cfg.kzt_rate?toKzt(amountTjs,+cfg.kzt_rate):null,code=payCode(ref);
  let qr='';if(cfg.kaspi_qr)qr=`<img src="${esc(cfg.kaspi_qr)}" alt="Kaspi QR" style="width:240px;max-width:100%">`;
  else if(cfg.kaspi_link)qr=await QR.toString(cfg.kaspi_link,{type:'svg',margin:1,width:240});
  const done=status!=='pending';
  return `<!DOCTYPE html><html lang=ru><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>Оплата · ${esc(brand)}</title>
<body style="font-family:system-ui,sans-serif;max-width:440px;margin:24px auto;padding:0 16px;color:#1b1b2f">
<h2 style="margin:0 0 4px">Оплата через Kaspi</h2><p style="color:#666;margin:0 0 14px">${esc(brand)} · ${esc(title)}</p>
<div style="background:#fff3f3;border:1px solid #f14635;border-radius:14px;padding:16px;text-align:center">
<div style="font-size:30px;font-weight:800">${kzt?kzt.toLocaleString('ru-RU')+' ₸':''}</div><div style="color:#666">${amountTjs} сомони${kzt?` · курс ${esc(cfg.kzt_rate)} ₸`:''}</div>
${done?'':`<div style="margin:14px auto">${qr||''}</div>
${cfg.kaspi_link?`<p><a href="${esc(cfg.kaspi_link)}" style="display:inline-block;background:#f14635;color:#fff;padding:12px 20px;border-radius:10px;text-decoration:none;font-weight:700">Открыть Kaspi</a></p>`:''}
${cfg.kaspi_phone?`<p>Или переводом по номеру: <b>${esc(cfg.kaspi_phone)}</b></p>`:''}
${cfg.kaspi_name?`<p>Получатель: <b>${esc(cfg.kaspi_name)}</b></p>`:''}
<p style="font-size:14px">Если есть поле для сообщения, укажите код <b style="font-size:17px">${code}</b></p>`}
</div>
<p id=st style="font-size:18px;font-weight:700;text-align:center">${LBL[status]||esc(status)}</p>
${done?'<p style="text-align:center;color:#666">Можно вернуться в приложение. Мы сообщим на почту, когда проверим оплату.</p>':`
<label style="display:block;margin:10px 0 4px">Скриншот чека (необязательно, ускорит проверку)</label><input type=file id=f accept="image/png,image/jpeg">
<button id=b style="display:block;width:100%;margin-top:14px;padding:14px;font-size:17px;background:#1b1b2f;color:#fff;border:0;border-radius:10px">Я оплатил</button>
<script>
document.getElementById('b').onclick=async()=>{const b=document.getElementById('b'),f=document.getElementById('f').files[0];b.disabled=true;
 let receipt=null;if(f){if(f.size>3e6){alert('Файл больше 3 МБ');b.disabled=false;return}receipt=await new Promise(r=>{const x=new FileReader();x.onload=()=>r(x.result);x.readAsDataURL(f)})}
 const r=await fetch(location.pathname+'/claim',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({receipt})});
 if(r.ok)location.reload();else{b.disabled=false;alert('Ошибка: '+r.status)}};
</script>`}</body></html>`}
const validReceipt=r=>r==null||r===''||(typeof r==='string'&&r.length<4.2e6&&/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(r));
module.exports={KEYS,validate,ready,toKzt,payCode,payPage,validReceipt};
