// Общий модуль холдинга: отправка писем (код входа, уведомления).
// Railway на тарифе Hobby блокирует SMTP, поэтому письма уходят через HTTPS API почтового сервиса.
//   MAIL_PROVIDER = resend | brevo | console   (console — письмо только печатается в лог, для демо)
//   MAIL_API_KEY  = ключ API выбранного сервиса
//   MAIL_FROM     = адрес отправителя (у resend — на подтверждённом домене; у brevo — подтверждённый адрес или домен)
//   MAIL_FROM_NAME= имя отправителя, например «iPrint.tj»
const P=()=>(process.env.MAIL_PROVIDER||'console').toLowerCase();
const configured=()=>P()==='console'||(!!process.env.MAIL_API_KEY&&!!process.env.MAIL_FROM);
const isEmail=s=>typeof s==='string'&&s.length<=254&&/^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[a-z]{2,}$/i.test(s);
const normEmail=s=>String(s||'').trim().toLowerCase();
const escHtml=s=>String(s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));

async function sendMail({to,subject,text,html}){
  if(!isEmail(to))throw new Error('bad email');
  html=html||`<div style="font-family:system-ui,sans-serif;font-size:15px;line-height:1.5">${escHtml(text).replace(/\n/g,'<br>')}</div>`;
  const from=process.env.MAIL_FROM,name=process.env.MAIL_FROM_NAME||'',key=process.env.MAIL_API_KEY;
  switch(P()){
    case 'resend':{
      const r=await fetch('https://api.resend.com/emails',{method:'POST',headers:{authorization:`Bearer ${key}`,'content-type':'application/json'},
        body:JSON.stringify({from:name?`${name} <${from}>`:from,to:[to],subject,text,html})});
      if(!r.ok)throw new Error('resend '+r.status+' '+(await r.text()).slice(0,200));return true}
    case 'brevo':{
      const r=await fetch('https://api.brevo.com/v3/smtp/email',{method:'POST',headers:{'api-key':key,'content-type':'application/json',accept:'application/json'},
        body:JSON.stringify({sender:{email:from,...(name?{name}:{})},to:[{email:to}],subject,textContent:text,htmlContent:html})});
      if(!r.ok)throw new Error('brevo '+r.status+' '+(await r.text()).slice(0,200));return true}
    default:console.log(`[mail→${to}] ${subject}\n${text}`);return true}
}
// Письмо с кодом входа
const sendLoginCode=(to,code,brand)=>sendMail({to,subject:`${brand}: код входа ${code}`,
  text:`Ваш код входа в ${brand}: ${code}\nКод действует 10 минут. Если вы не запрашивали код, просто удалите это письмо.`,
  html:`<div style="font-family:system-ui,sans-serif;font-size:15px"><p>Ваш код входа в <b>${escHtml(brand)}</b>:</p><p style="font-size:30px;letter-spacing:6px;font-weight:700">${code}</p><p style="color:#666">Код действует 10 минут. Если вы не запрашивали код, просто удалите это письмо.</p></div>`});
module.exports={sendMail,sendLoginCode,isEmail,normEmail,configured,provider:P};
