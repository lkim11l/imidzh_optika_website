import {renderOrders} from './ui/admin-orders.js';
import {renderPickupReservations} from './ui/admin-pickup-reservations.js';
import {optimizedImageURL} from './data/product-images.js';
import {makeProductSlug} from './ui/product-address.js';
import {renderEditorialEditor} from './ui/editorial-editor.js?v=eduard-home1';
import {AdminPreview} from './ui/admin-preview.js?v=brands3rows1';
import {isConfigured,signIn,signOut,restoreSession,listRows,saveRow,uploadImage,request} from './data/supabase.js';
import {AdminGallery} from './ui/admin-gallery.js?v=tatnet-photos1';
import {contentFields,loadContent,saveContent} from './data/content.js';
import {renderBrandManager} from './ui/admin-brands.js?v=preview1';
import {confirmDeletion,deleteProduct,deleteBooking,cleanupProductFiles,deletionError} from './ui/admin-delete.js?v=1';
import {openCatalogImport} from './ui/admin-catalog-import.js?v=1';
const $=s=>document.querySelector(s);
const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let productPreview=null,workspacePreview=null,disposeEditorial=null;
const gallery=new AdminGallery($('#photo-gallery'),()=>{dirty=true;updateProductPreview();});
let draftId=null;
let rows=[],editing=null,tab='products',busy=false,dirty=false,generation=0;
const message=text=>{$('#message').textContent=text;};
const error=e=>message(e.message || 'Не удалось выполнить операцию.');
function resetWorkspace(){disposeEditorial?.();disposeEditorial=null;productPreview?.dispose();productPreview=null;workspacePreview?.dispose();workspacePreview=null;gallery.reset();dirty=false;generation++;rows=[];editing=null;$('#workspace-body').replaceChildren();$('#workspace').hidden=true;$('#login-panel').hidden=false;$('#logout').hidden=true;$('#editor').close();$('#product-form').reset();}
if(!isConfigured()){message('Подключение Supabase ещё не настроено.');$('#login button').disabled=true;}
$('#login').addEventListener('submit',async e=>{e.preventDefault();const button=e.currentTarget.querySelector('button');button.disabled=true;message('Входим…');const data=new FormData(e.currentTarget);try{await signIn(data.get('email'),data.get('password'),data.has('remember'));e.target.reset();$('#login-panel').hidden=true;$('#workspace').hidden=false;$('#logout').hidden=false;await showTab('products');}catch(e){error(e);}finally{button.disabled=false;}});
$('#logout').onclick=async()=>{if(busy)return;if(dirty&&!confirm('Выйти без сохранения изменений?'))return;try{await signOut();}catch{}finally{resetWorkspace();message('Вы вышли из аккаунта.');}};
const pickupReservationsTab=$('[data-tab="reservations"]');
if(pickupReservationsTab)pickupReservationsTab.hidden=window.OPTIKA_CONFIG?.pickupReservations!==true;
document.querySelectorAll('[data-tab]').forEach(button=>button.onclick=()=>{if(busy)return;if(dirty&&!confirm('Перейти без сохранения изменений?'))return;dirty=false;showTab(button.dataset.tab);});
async function showTab(next){disposeEditorial?.();disposeEditorial=null;workspacePreview?.dispose();workspacePreview=null;const current=++generation;tab=next;document.querySelectorAll('[data-tab]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.tab===tab)));$('#workspace-body').innerHTML='<p>Загрузка…</p>';message('');try{if(tab==='products'){const loaded=await listRows(true);if(current!==generation)return;rows=loaded;renderProducts();}else if(tab==='brands'){const [content,products]=await Promise.all([loadContent(),listRows(true)]);if(current!==generation)return;$('#workspace-body').innerHTML='<div class="admin-preview-layout"><div id="brands-editor-pane" class="admin-edit-pane"></div><div id="brands-preview-host" class="admin-preview-host"></div></div>';workspacePreview=new AdminPreview($('#brands-preview-host'));renderBrandManager($('#brands-editor-pane'),content,products,{onPreview:(entries,publishedProducts,changed)=>workspacePreview?.updateBrands(entries,publishedProducts,changed),message,setDirty:value=>dirty=value,setBusy:value=>{busy=value;$('#logout').disabled=value;document.querySelectorAll('[data-tab]').forEach(b=>b.disabled=value);}});}else if(tab==='orders'){await renderOrders($('#workspace-body'),{message,setBusy:setListBusy,isCurrent:()=>current===generation});}else if(tab==='reservations'){await renderPickupReservations($('#workspace-body'),{message,setBusy:setListBusy,isCurrent:()=>current===generation});}else if(tab==='bookings'){const bookings=await request('/rest/v1/optika_bookings?select=*&order=created_at.desc&limit=500',{authenticated:true});if(current!==generation)return;renderBookings(bookings);}else{const content=await loadContent();if(current!==generation)return;renderContent(content);}}catch(e){if(current===generation){$('#workspace-body').innerHTML='<button id="retry">Повторить загрузку</button>';$('#retry').onclick=()=>showTab(tab);error(e);}}}
function renderProducts(){
 $('#workspace-body').innerHTML='<div class="heading"><div><h1>Коллекция</h1><p class="count">'+rows.length+' товаров · общий каталог сайта optikim.ru</p></div><button class="primary" id="new-product">Добавить товар</button></div><div class="toolbar"><input id="product-search" type="search" placeholder="Найти бренд или модель" aria-label="Поиск товаров"><button id="refresh">Обновить</button></div><div id="product-list"></div>';
 const importButton=document.createElement('button');importButton.type='button';importButton.textContent='Импорт товаров';importButton.onclick=()=>openCatalogImport(()=>showTab('products'));$('.toolbar').append(importButton);
 const cleanupButton=document.createElement('button');cleanupButton.type='button';cleanupButton.textContent='Повторить очистку фото';cleanupButton.onclick=async()=>{if(busy)return;setListBusy(true);try{const result=await cleanupProductFiles();message(cleanupMessage(result));}finally{setListBusy(false);}};$('.toolbar').append(cleanupButton);
 $('#new-product').onclick=()=>editProduct(null);$('#refresh').onclick=()=>showTab('products');$('#product-search').oninput=renderList;renderList();
}
function renderList(){const q=$('#product-search').value.toLocaleLowerCase('ru');const filtered=rows.filter(r=>`${r.data.brand} ${r.data.model}`.toLocaleLowerCase('ru').includes(q));$('#product-list').innerHTML=filtered.length?'<div class="table-wrap"><table><thead><tr><th>Фото</th><th>Модель</th><th>Цена</th><th>Видимость</th><th>Действие</th></tr></thead><tbody>'+filtered.map(r=>`<tr><td><div class="admin-product-thumb"><img loading="lazy" src="${esc(optimizedImageURL(r.data.images?.[0]?.src||'',320))}" alt="${esc(r.data.images?.[0]?.alt||r.data.model)}"><span hidden>Нет фото</span></div></td><td><strong>${esc(r.data.brand)}</strong>${esc(r.data.model)}</td><td>${Number(r.data.price).toLocaleString('ru-RU')} ₽</td><td><span class="badge">${r.data.isMock?'Демонстрационный · скрыт':r.published?'В каталоге':'Черновик · скрыт'}</span></td><td><div class="catalog-actions"><button data-edit="${esc(r.id)}">Изменить</button><button class="${r.published?'remove-catalog':''}" data-publication="${esc(r.id)}">${r.data.isMock?'Настроить видимость':r.published?'Убрать из каталога':'Опубликовать'}</button><button class="danger" data-delete-product="${esc(r.id)}" aria-label="Удалить товар ${esc(r.data.brand)} ${esc(r.data.model)}">Удалить</button></div></td></tr>`).join('')+'</tbody></table></div>':'<p class="empty">Товары не найдены. Добавьте первую модель.</p>';document.querySelectorAll('.admin-product-thumb img').forEach(img=>{img.onerror=()=>{img.hidden=true;img.nextElementSibling.hidden=false;};if(img.complete&&!img.naturalWidth)img.onerror();});document.querySelectorAll('[data-edit]').forEach(b=>b.onclick=()=>editProduct(rows.find(r=>r.id===b.dataset.edit)));document.querySelectorAll('[data-publication]').forEach(b=>b.onclick=()=>{const row=rows.find(r=>r.id===b.dataset.publication);row?.data.isMock?editProduct(row):changePublication(b.dataset.publication);});}
async function changePublication(id){
 if(busy)return;const row=rows.find(item=>item.id===id);if(!row)return;
 if(row.published&&!confirm(`Убрать «${row.data.brand} ${row.data.model}» из каталога? Товар останется в админке, и его можно будет вернуть.`))return;
 busy=true;document.querySelectorAll('[data-publication],[data-delete-product],[data-edit],#new-product,#refresh,[data-tab],#logout').forEach(button=>button.disabled=true);
 try{const saved=await saveRow({...row,published:!row.published},row.updated_at);rows[rows.indexOf(row)]=saved;renderList();message(saved.published?'Товар возвращён в каталог.':'Товар убран из каталога. Его можно вернуть кнопкой в списке.');}
 catch(e){error(e);}
 finally{busy=false;document.querySelectorAll('[data-publication],[data-delete-product],[data-edit],#new-product,#refresh,[data-tab],#logout').forEach(button=>button.disabled=false);}
}
function setListBusy(value){busy=value;document.querySelectorAll('#workspace button,#workspace input,#workspace select,#logout').forEach(el=>el.disabled=value);}
function cleanupMessage(result){return result.failed||result.pending?'Очистка файлов не завершена: нажмите «Повторить очистку фото».':'Неиспользуемые файлы удалённых товаров очищены. Общие фотографии сохранены.';}
async function removeProduct(id){
 if(busy)return;const row=rows.find(r=>r.id===id);if(!row)return;
 if(!await confirmDeletion({title:'Удалить товар?',description:'«'+row.data.brand+' '+row.data.model+'» исчезнет из каталога и админки. Его фотографии в хранилище также будут удалены, если не используются другими товарами или страницами.'}))return;
 setListBusy(true);message('Удаляем товар и очищаем фотографии…');
 try{const result=await deleteProduct(row);rows=rows.filter(r=>r.id!==id);renderList();$('.count').textContent=rows.length+' товаров · общий каталог сайта optikim.ru';message(result.removed?'Товар удалён. '+cleanupMessage(result.cleanup):'Товар уже удалён. '+cleanupMessage(result.cleanup));}
 catch(e){message(deletionError(e));}finally{setListBusy(false);}
}
$('#workspace-body').addEventListener('click',event=>{const button=event.target.closest('[data-delete-product]');if(button)removeProduct(button.dataset.deleteProduct);});
const field=name=>$('#product-form').elements.namedItem(name);
function editProduct(row){editing=row;draftId=row?.id||crypto.randomUUID();dirty=false;$('#product-form').reset();$('#editor-message').textContent='';$('#editor-title').textContent=row?'Редактирование товара':'Новый товар';const p=row?.data||{};for(const key of ['brand','model','category','gender','price','oldPrice','shortDescription','description','popularity'])if(p[key]!=null)field(key).value=p[key];gallery.reset(p.images||[]);for(const key of ['isFeatured','isNew','isMock'])field(key).checked=!!p[key];field('published').checked=row ? !!row.published : true;for(const [key,label] of [['shape','Форма'],['color','Цвет'],['material','Материал оправы']])field(key).value=p.attributes?.[label]||'';$('#editor').showModal();productPreview ||= new AdminPreview($('#product-preview-host'),{product:true});updateProductPreview();}
function currentProductSlug(){return editing?.slug||makeProductSlug(field('brand').value.trim(),field('model').value.trim(),draftId);}
function updateProductPreview(){
 if(!productPreview||!$('#editor').open)return;
 const value=k=>field(k).value.trim();
 const product={...editing?.data,id:editing?.id,slug:currentProductSlug(),brand:value('brand'),model:value('model'),category:value('category'),gender:value('gender'),price:Number(value('price')),oldPrice:value('oldPrice')?Number(value('oldPrice')):null,shortDescription:value('shortDescription'),description:value('description'),isFeatured:field('isFeatured').checked,isNew:field('isNew').checked,isMock:field('isMock').checked,popularity:Number(value('popularity')),images:gallery.items.map(item=>({...item.image,src:item.preview||item.image.src,alt:item.image.alt||value('model')})),attributes:{...editing?.data.attributes,'Форма':value('shape'),'Цвет':value('color'),'Материал оправы':value('material')}};
 productPreview.updateProduct(product,{published:field('published').checked,dirty});
}
function closeEditor(){if(busy)return;if(dirty&&!confirm('Закрыть без сохранения изменений?'))return;dirty=false;productPreview?.clear();gallery.reset();$('#editor').close();}
$('#close-editor').onclick=closeEditor;$('#cancel-editor').onclick=closeEditor;$('#editor').addEventListener('cancel',e=>{e.preventDefault();closeEditor();});$('#product-form').addEventListener('input',()=>{dirty=true;updateProductPreview();});$('#product-form').addEventListener('change',()=>{dirty=true;updateProductPreview();});
window.addEventListener('beforeunload',e=>{if(dirty){e.preventDefault();e.returnValue='';}});
function setBusy(value){busy=value;$('#logout').disabled=value;$('#product-form').querySelectorAll('button,input,textarea,select').forEach(el=>el.disabled=value);gallery.setBusy(value);}
$('#upload').onchange=e=>{try{gallery.addFiles(Array.from(e.target.files));$('#editor-message').textContent='Фотографии добавлены. Выберите главную и сохраните товар.';}catch(e){$('#editor-message').textContent=e.message;}finally{$('#upload').value='';}};
$('#replace-photo').onchange=e=>{try{if(e.target.files[0]){gallery.replaceFile(e.target.files[0]);$('#editor-message').textContent='Фотография заменена. Сохраните товар.';}}catch(e){$('#editor-message').textContent=e.message;}finally{$('#replace-photo').value='';}};
$('#add-photo-url').onclick=()=>{try{gallery.addURL($('#photo-url').value.trim());$('#photo-url').value='';$('#editor-message').textContent='Фотография добавлена. Сохраните товар.';}catch(e){$('#editor-message').textContent=e.message;}};
$('#product-form').onsubmit=async e=>{e.preventDefault();if(busy||!e.target.reportValidity())return;if(gallery.cropping){$('#editor-message').textContent='Завершите обрезку фотографии перед сохранением.';return;}const d=new FormData(e.target),value=k=>String(d.get(k)||'').trim();if(!gallery.items.length){$('#editor-message').textContent='Добавьте хотя бы одну фотографию.';return;}if(value('oldPrice')&&Number(value('oldPrice'))<=Number(value('price'))){$('#editor-message').textContent='Старая цена должна быть больше текущей.';return;}
 const data={...editing?.data,brand:value('brand'),model:value('model'),category:value('category'),gender:value('gender'),price:Number(value('price')),oldPrice:value('oldPrice')?Number(value('oldPrice')):null,shortDescription:value('shortDescription'),description:value('description'),popularity:Number(value('popularity')),isFeatured:d.has('isFeatured'),isNew:d.has('isNew'),isMock:d.has('isMock'),images:[],attributes:{...editing?.data.attributes,'Форма':value('shape'),'Цвет':value('color'),'Материал оправы':value('material')}};
 setBusy(true);$('#editor-message').textContent='Сохраняем…';try{data.images=await gallery.prepare(uploadImage,text=>{$('#editor-message').textContent=text;},`${value('brand')} ${value('model')}`);$('#editor-message').textContent='Сохраняем товар…';await saveRow({id:editing?.id||draftId,slug:currentProductSlug(),published:d.has('published'),data},editing?.updated_at);dirty=false;productPreview?.clear();gallery.reset();$('#editor').close();await showTab('products');message(data.isMock ? 'Демонстрационный товар сохранён. Он скрыт от покупателей.' : d.has('published') ? 'Товар опубликован. Обновите страницу каталога, чтобы увидеть его.' : 'Товар сохранён как черновик и не отображается на сайте.');}catch(e){$('#editor-message').textContent=e.message;}finally{setBusy(false);}};
function renderContent(row){
 $('#workspace-body').innerHTML='<div class="admin-preview-layout"><div class="admin-edit-pane" id="editorial-pane"></div><div id="content-preview-host" class="admin-preview-host"></div></div>';
 workspacePreview=new AdminPreview($('#content-preview-host'));
 disposeEditorial=renderEditorialEditor($('#editorial-pane'),row,{about:tab==='about',promotions:tab==='promotions',preview:workspacePreview,onDirty:value=>dirty=value,onBusy:value=>{busy=value;$('#logout').disabled=value;document.querySelectorAll('[data-tab]').forEach(button=>button.disabled=value);},message});
}


function renderBookings(bookings){$('#workspace-body').innerHTML='<div class="heading"><div><h1>Заявки</h1><p class="count">Последние 500 заявок · '+bookings.filter(b=>b.status==='new').length+' новых</p></div><button id="refresh">Обновить</button></div>'+(bookings.length?'<div class="table-wrap"><table><thead><tr><th>Дата</th><th>Имя</th><th>Телефон</th><th>Обращение</th><th>Статус</th><th>Действие</th></tr></thead><tbody>'+bookings.map(b=>`<tr><td>${esc(new Date(b.created_at).toLocaleString('ru-RU'))}</td><td>${esc(b.name)}</td><td><a href="tel:${esc(b.phone)}">${esc(b.phone)}</a></td><td>${bookingDirectionLabel(b)||(b.kind==='fitting'?'Примерка':'Проверка зрения')}${b.kind==='fitting'?'<p>'+esc(b.product_label||'')+'</p>':''}</td><td><select class="status-select" aria-label="Статус заявки ${esc(b.name)}" data-status="${esc(b.id)}" data-current="${esc(b.status)}">${[['new','Новая'],['contacted','Связались'],['closed','Закрыта']].map(([value,label])=>`<option value="${value}" ${b.status===value?'selected':''}>${label}</option>`).join('')}</select></td><td><button class="danger" data-delete-booking="${esc(b.id)}" aria-label="Удалить заявку ${esc(b.name)}">Удалить</button></td></tr>`).join('')+'</tbody></table></div>':'<p class="empty panel">Заявок пока нет.</p>');$('#refresh').onclick=()=>showTab('bookings');document.querySelectorAll('[data-status]').forEach(select=>select.onchange=async()=>{if(busy){select.value=select.dataset.current;return;}setListBusy(true);try{const result=await request(`/rest/v1/optika_bookings?id=eq.${encodeURIComponent(select.dataset.status)}&status=eq.${encodeURIComponent(select.dataset.current)}`,{method:'PATCH',authenticated:true,body:{status:select.value},headers:{Prefer:'return=representation'}});if(!result.length)throw new Error('Статус уже изменён. Обновите список.');select.dataset.current=select.value;const booking=bookings.find(b=>b.id===select.dataset.status);if(booking)booking.status=select.value;message('Статус заявки сохранён.');}catch(e){select.value=select.dataset.current;error(e);}finally{setListBusy(false);}});
 document.querySelectorAll('[data-delete-booking]').forEach(button=>button.onclick=async()=>{
  if(busy)return;const row=bookings.find(b=>b.id===button.dataset.deleteBooking);if(!row)return;
  const date=new Date(row.created_at).toLocaleString('ru-RU');
  if(!await confirmDeletion({title:'Удалить заявку?',description:'Заявка от '+date+' ('+row.name+'). Имя, телефон и связанная запись почтовой очереди будут удалены из рабочей базы. Уже отправленные письма и резервные копии этим действием не удаляются.'}))return;
  setListBusy(true);message('Удаляем заявку…');
  try{await deleteBooking(row);renderBookings(bookings.filter(b=>b.id!==row.id));message('Заявка удалена из рабочей базы.');}
  catch(e){message(deletionError(e));}finally{setListBusy(false);}
 });}

function bookingDirectionLabel(booking){
 if(booking.kind==='fitting')return '';
 if(booking.direction==='progressive')return 'Прогрессивные очки';
 if(booking.direction==='miyosmart')return 'Заказ HOYA MiYOSMART по рецепту';
 return '';
}
window.addEventListener('optika:session-ended',()=>{resetWorkspace();message('Вход завершён в другом окне.');});
if(isConfigured()){
 const button=$('#login button');button.disabled=true;message('Проверяем сохранённый вход…');
 restoreSession().then(async user=>{if(user){$('#login-panel').hidden=true;$('#workspace').hidden=false;$('#logout').hidden=false;await showTab('products');}else message('');}).catch(error).finally(()=>{button.disabled=false;});
}
