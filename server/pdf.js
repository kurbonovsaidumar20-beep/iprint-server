// Печатный PDF из макета: размер с вылетами (bleed 3 мм) + метки реза по краям. Единицы макета — мм.
const PDFDocument=require('pdfkit'),path=require('path');
const B=3,MARK=8,PT=72/25.4;
const PROD={card:[90,50],flyer:[148,210],invite:[105,148],sticker:[60,60],mug:[200,90],tshirt:[250,300]};
const FD=path.join(__dirname,'fonts');
function rgb(c){return c||'#000000'}
function drawEl(d,e,off){
  const x=e.x+off,y=e.y+off;
  d.save();
  const hasR=!!e.r;
  if(e.k==='text'){
    if(e.emoji){d.restore();return}                 // эмодзи в PDF не печатаем (нет шрифта): в проде заменить на растровую/векторную графику
    d.font(path.join(FD,e.b?'DejaVuSans-Bold.ttf':'DejaVuSans.ttf')).fontSize(e.fs).fillColor(rgb(e.c));
    const ls=String(e.t||'').split('\n'),w=Math.max(...ls.map(l=>d.widthOfString(l))),h=ls.length*e.fs*1.2;
    if(hasR)d.rotate(e.r,{origin:[x+w/2,y+h/2]});
    ls.forEach((l,i)=>d.text(l,x,y+i*e.fs*1.2-e.fs*.04,{lineBreak:false}));
  }else if(e.k==='shape'){
    const {w,h}=e;d.fillColor(rgb(e.c)).fillOpacity(e.o??1);
    if(hasR)d.rotate(e.r,{origin:[x+w/2,y+h/2]});
    switch(e.sh){
      case 'circle':d.ellipse(x+w/2,y+h/2,w/2,h/2).fill();break;
      case 'round':d.roundedRect(x,y,w,h,Math.min(w,h)*.2).fill();break;
      case 'tri':d.polygon([x+w/2,y],[x+w,y+h],[x,y+h]).fill();break;
      case 'star':{const p=[];for(let i=0;i<10;i++){const r=i%2?.2:.5,a=-Math.PI/2+i*Math.PI/5;p.push([x+w*(.5+r*Math.cos(a)),y+h*(.5+r*Math.sin(a))])}d.polygon(...p).fill();break}
      case 'heart':d.translate(x,y).scale(w/24,h/22).path('M12 21.5C5 15 1 11.5 1 7a5.5 5.5 0 0 1 11-1.2A5.5 5.5 0 0 1 23 7c0 4.5-4 8-11 14.5z').fill();break;
      default:d.rect(x,y,w,h).fill();
    }
  }else if(e.k==='image'&&/^data:image\/(png|jpeg|jpg);base64,/.test(e.href||'')){
    if(hasR)d.rotate(e.r,{origin:[x+e.w/2,y+e.h/2]});
    try{d.image(Buffer.from(e.href.split(',')[1],'base64'),x,y,{width:e.w,height:e.h})}catch(err){}
  }
  d.restore();
}
function designPdf(design,{proof=false,title='iPrint'}={}){
  const [w,h]=PROD[design.prod]||PROD.card,W=w+2*B,H=h+2*B,PW=W+2*MARK,PH=H+2*MARK;
  const d=new PDFDocument({size:[PW*PT,PH*PT],margin:0,info:{Title:title,Producer:'iPrint.tj'}});
  d.scale(PT);                                      // дальше всё в мм
  d.save();d.rect(MARK,MARK,W,H).clip();            // содержимое обрезается по вылету
  if(design.bg)d.rect(MARK,MARK,W,H).fillColor(design.bg).fill();
  for(const e of design.els||[])drawEl(d,e,MARK);
  d.restore();
  d.lineWidth(.15).strokeColor('#000000');           // метки реза (на линии обреза, вне вылета)
  const x0=MARK+B,y0=MARK+B,x1=x0+w,y1=y0+h,g=1;
  for(const x of [x0,x1]){d.moveTo(x,0).lineTo(x,MARK-g).stroke();d.moveTo(x,PH).lineTo(x,PH-MARK+g).stroke()}
  for(const y of [y0,y1]){d.moveTo(0,y).lineTo(MARK-g,y).stroke();d.moveTo(PW,y).lineTo(PW-MARK+g,y).stroke()}
  if(proof){d.dash(1,{space:1}).strokeColor('#e6007e').lineWidth(.2);
    if(design.prod==='sticker')d.circle(x0+w/2,y0+h/2,w/2).stroke();else d.rect(x0,y0,w,h).stroke();}
  d.end();return d;
}
module.exports={designPdf,PROD};
