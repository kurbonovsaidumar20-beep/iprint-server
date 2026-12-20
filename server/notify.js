// Уведомления клиенту: письмо на почту (общий модуль shared/mailer.js) + Telegram, если задан TG_BOT_TOKEN и chat_id у клиента.
const {sendMail}=require('./shared/mailer');
const BRAND='iPrint.tj';
async function telegram(chat,text){const tk=process.env.TG_BOT_TOKEN;if(!tk||!chat)return;
  try{await fetch(`https://api.telegram.org/bot${tk}/sendMessage`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({chat_id:chat,text})})}catch(e){console.error('tg',e.message)}}
async function notifyUser(u,text){if(!u)return;const s=u.settings?JSON.parse(u.settings):{};
  if(u.email&&s.sms!==false)try{await sendMail({to:u.email,subject:text.slice(0,120),text})}catch(e){console.error('mail',e.message)}
  if(s.tg!==false)await telegram(u.tg_chat,text)}
module.exports={notifyUser,BRAND};
