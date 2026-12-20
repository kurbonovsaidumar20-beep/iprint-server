// Единая таблица цен: СЕРВЕР считает итог, браузеру цену не верим.
const PRICE={card:[[100,.45],[250,.32],[500,.25],[1000,.18],[5000,.12],[10000,.09]],flyer:[[100,.75],[500,.42],[1000,.3],[5000,.2],[10000,.15]],invite:[[20,2.4],[100,1.5],[300,1.1],[1000,.8]],sticker:[[50,1.1],[200,.7],[1000,.4],[5000,.25]],mug:[[1,48],[12,38],[48,31],[200,26]],tshirt:[[1,95],[10,78],[50,62],[200,52]]};
const SV={b:60,s:120,p:250};
const LD=[0,.05,.1];
const level=spent=>spent>=5000?2:spent>=1000?1:0;
const unit=(pr,q)=>{let u=PRICE[pr][0][1];for(const [f,v] of PRICE[pr])if(q>=f)u=v;return u};
function printTotal({prod,q,prem,exp,del},spent){
  if(!PRICE[prod])throw new Error('bad product');q=Math.floor(q);
  if(!(q>=PRICE[prod][0][0])||q>1000000)throw new Error('bad quantity');
  const t=unit(prod,q)*q*(prem?1.3:1)*(exp?1.3:1)*(1-LD[level(spent)]);
  return Math.round((t+(del?10:0))*100)/100;}
const serviceTotal=({pkg,urg})=>{if(!SV[pkg])throw new Error('bad package');return Math.round(SV[pkg]*(urg?1.5:1))};
module.exports={PRICE,printTotal,serviceTotal,level};
