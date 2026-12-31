import {catalogSEOBatch} from './catalog-seo-batch.js';
const escapeHTML=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const selected=new Map(catalogSEOBatch.map(product=>[product.slug,product]));
export function usableSchemaAttribute(name,value){
 return !!name.trim() && (typeof value==='string'||typeof value==='number') && !!String(value).trim() && !(/размер\s+линзы/i.test(name)&&/^0(?:[,.]0+)?\s*(?:мм|mm)?$/i.test(String(value).trim()));
}
export function selectedSEOProduct(product){
 const expected=selected.get(product?.slug);
 return !!expected&&product.isMock!==true&&['brand','model','category'].every(key=>product[key]===expected[key]);
}
export function productSchemaAdditions(product){
 if(!selectedSEOProduct(product))return {};
 const properties=Object.entries(product.attributes||{}).filter(([name,value])=>typeof value==='string'&&usableSchemaAttribute(name,value)).map(([name,value])=>({'@type':'PropertyValue',name,value}));
 return {category:'Солнцезащитные очки',...(properties.length?{additionalProperty:properties}:{})};
}
export function productSEOAdditionHTML(product){
 if(!selectedSEOProduct(product))return '';
 return `<details data-product-seo-addition><summary>${escapeHTML(product.brand)}: солнцезащитные очки в Москве</summary><p>Модель <strong>${escapeHTML(product.brand)} ${escapeHTML(product.model)}</strong> — в каталоге солнцезащитных очков «Имидж Оптики». Рассмотрите фотографии и характеристики, а при выборе в салоне сравните форму и посадку оправы.</p><p>Перед покупкой уточните у салона наличие модели, актуальную стоимость и условия получения. <a href="/catalog/sunglasses">Сравнить другие солнцезащитные очки ↗</a></p></details>`;
}
export function catalogSEOAdditionHTML(category){
 if(category==='optical')return '<aside class="guide-cta" data-catalog-seo-addition="optical"><h2>Оправы для очков в Москве: выбор и посадка</h2><p>Подбор оправы начинается с формы, посадки и вашего стиля. В «Имидж Оптике» поможем сравнить модели и обсудить сочетание оправы с выбранными линзами.</p><p>Взрослым доступна <a href="/proverka-zreniya">бесплатная проверка зрения и подбор очков</a>. Если выбираете <a href="/lenses/progressivnye-linzy">оправу для прогрессивных очков</a>, совместимость и необходимые измерения согласуют индивидуально.</p></aside>';
 if(category==='sunglasses')return '<aside class="guide-cta" data-catalog-seo-addition="sunglasses"><h2>Солнцезащитные очки в Москве — выберите свою модель</h2><p>Сравните бренды, форму и характеристики моделей в каталоге. При выборе солнцезащитных очков по форме лица полезно оценить посадку и пропорции оправы на примерке в салоне «Имидж Оптика».</p><p>Перед покупкой уточните наличие, актуальную цену и условия получения. Посмотреть другие модели можно в <a href="/catalog/optical">каталоге оправ для зрения</a>; узнать о видах линз — в <a href="/lenses/kak-vybrat-linzy">руководстве по выбору линз</a>.</p></aside>';
 return '';
}

// The lens colour was verified against each exact public model and its labelled
// specification. Ignore sales prose, another edition or a later conflicting edit.
const editionShades=new Map([
 ['2a53d3df-632c-4cb7-9785-e3413d39c55d','дымчато-сиреневый градиент'],
 ['44538f58-8015-4468-9b37-40c9faa53531','розово-сиреневый градиент'],
 ['f9e29b21-b135-4ea7-8d75-e68970e5029f','небесно-голубой градиент']
]);
export function editionShadeHTML(product){
 const shade=editionShades.get(product.id);
 if(!shade||product.isMock||product.category!=='sunglasses'||product.brand!=='Renaissance'||product.model!=='RENAISSANCE LXI (61)')return '';
 const fields=String(product.description||'').split(/\r?\n/).map(line=>line.trim()).filter(line=>/^- (Цвет линз|Линзы):/i.test(line));
 if(fields.length!==1||!['- Цвет линз: '+shade,'- Линзы: фотохромные, '+shade].includes(fields[0]))return '';
 return `<span class="edition-shade">Линзы — ${escapeHTML(shade)}</span>`;
}

function measuredEdition(p){
 if(!p?.id||!p.slug||p.isMock||p.category!=='optical'||p.brand!=='Silhouette')return null;
 const key=/^5515_((?:CL 9040|CQ 6560|FK 7010|CR 7538) ([1-9]\d)\/([1-9]\d)) Sil_TMA_MUST_17$/.exec(p.model);
 if(!key)return null;
 const text=String(p.shortDescription||'').trim().replace(/\s+/g,' ');
 if(text!==`Размер заушника 150 Размер линзы ${key[2]} Ширина переносицы ${key[3]}`)return null;
 return key[1];
}
export function modelEditionsHTML(product, catalogue=[]){
 const current=measuredEdition(product);
 if(!current)return '';
 const editions=new Map();
 for(const p of catalogue){
  const key=measuredEdition(p);
  if(!key)continue;
  if(editions.has(key))return '';
  editions.set(key,p);
 }
 if(editions.get(current)?.id!==product.id || editions.get(current)?.slug!==product.slug)return '';
 const links=[];
 for(const [key,other] of [...editions.entries()].sort(([a],[b])=>a<b?-1:a>b?1:0)){
  if(other.id===product.id || other.slug===product.slug)continue;
  const color=other.attributes?.['Цвет'];
  const note=['Черный','Серебро','Золото'].includes(color)?' · '+color:'';
  links.push(`<li><a href="/product/${encodeURIComponent(other.slug)}">${escapeHTML(key+note)}</a></li>`);
 }
 if(!links.length)return '';
 return `<nav class="model-editions" aria-label="Другие варианты Silhouette 5515"><strong>Другие варианты Silhouette 5515</strong><p>После кода указаны ширина линзы и ширина переносицы в миллиметрах.</p><ul>${links.join('')}</ul></nav>`;
}
