// Уведомления клиенту. Здесь заглушка: консоль (+ Telegram, если задан TG_BOT_TOKEN и chat_id у клиента).
// Для реальных SMS (Таджикистан — местный SMS-шлюз/оператор) подключите адаптер вместо console.
async function sms(phone,text){console.log(`[sms→${phone}] ${text}`)}
async function telegram(chat,text){const tk=process.env.TG_BOT_TOKEN;if(!tk||!chat)return;
  try{await fetch(`https://api.telegram.org/bot${tk}/sendMessage`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({chat_id:chat,text})})}catch(e){console.error('tg',e.message)}}
async function notifyUser(u,text){const s=u.settings?JSON.parse(u.settings):{};if(s.sms)await sms(u.phone,text);if(s.tg!==false)await telegram(u.tg_chat,text)}
module.exports={sms,notifyUser};
