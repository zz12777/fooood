-- 壽星優惠更新（2026-12-01）

-- 0. 確保需要的欄位都在（已經有的會略過）
alter table public.birthday_brands add column if not exists when_type text;
alter table public.birthday_brands add column if not exists counties text[] not null default '{}';
alter table public.birthday_brands add column if not exists counties_checked_at timestamptz;
alter table public.birthday_brands add column if not exists counties_status text;

-- 1. 好食多涮涮鍋：來源換成新連結，優惠補上另一則分享的內容
update public.birthday_brands set
  source = 'https://www.threads.com/share/BAvtv6NLIn',
  offer = offer || '；也有分享寫當月壽星送一公斤蛤蜊或一公斤的蝦'
where brand = '好食多涮涮鍋' and offer not like '%一公斤%';

-- 2. 補充備註（接在原本備註後面，重複執行不會重複加）
update public.birthday_brands set note = coalesce(nullif(note, '') || '；', '') || '下載 APP「31俱樂部」綁定會員和生日後，隔天才會自動匯入生日兌換券'
where brand = '31冰淇淋' and coalesce(note, '') not like '%下載 APP「31俱%';
update public.birthday_brands set note = coalesce(nullif(note, '') || '；', '') || '在官方 LINE（@habibimacaron）綁定會員後馬上就能看到生日券，另有折價券可用（有金額限制）'
where brand = 'HABIBI' and coalesce(note, '') not like '%在官方 LINE（@%';
update public.birthday_brands set note = coalesce(nullif(note, '') || '；', '') || '在 LINE 搜尋「大師兄餐飲集團」綁定會員就有買一送一券，另有入會禮；週二有免費加麵卡'
where brand = '銷魂麵鋪' and coalesce(note, '') not like '%在 LINE 搜尋「%';
update public.birthday_brands set note = coalesce(nullif(note, '') || '；', '') || 'LINE 綁定 Ocard 會員就有不限品項買一送一'
where brand = '季緣' and coalesce(note, '') not like '%LINE 綁定 Oc%';
update public.birthday_brands set note = coalesce(nullif(note, '') || '；', '') || '要下載 APP「善菓蔬食」綁定會員，需要消費才能換生日禮焦糖達克瓦茲'
where brand = '善菓屋' and coalesce(note, '') not like '%要下載 APP「善菓%';
update public.birthday_brands set note = coalesce(nullif(note, '') || '；', '') || '王品集團旗下台式料理；內用或外帶單筆滿 500 元可換一份，有達金額時同桌其他壽星也能同時使用；可下載 APP「王品瘋美食」綁定會員，還有其他王品集團餐廳的優惠'
where brand = '丰禾台式小館' and coalesce(note, '') not like '%王品集團旗下台式料理%';

-- 3. 新品牌（已經有的品牌會略過，不會覆蓋）
insert into public.birthday_brands (brand, offer, tags, note, source, when_type, counties, counties_status, counties_checked_at) values
  ('老爺燒肉', '當日壽星 65 折，當月壽星 85 折', array['燒烤/串燒']::text[], null, 'https://www.threads.com/share/H6SYNtF0_', 'day_month', '{}'::text[], null, null),
  ('好好吃肉', '當月壽星用餐全桌餐點 9 折', array['韓式', '燒烤/串燒']::text[], null, 'https://www.threads.com/share/H6SYNtF0_', 'month', '{}'::text[], null, null),
  ('九勺涮涮鍋', '壽星生日前後七天開兩鍋送 12 隻蝦，三鍋送 20 隻蝦，上限六鍋送 50 隻蝦', array['火鍋']::text[], null, 'https://www.threads.com/share/H6SYNtF0_', 'window', '{}'::text[], null, null),
  ('極鮮火鍋', '當日壽星與同行者 9 折並贈精美禮物；當月壽星贈精美禮物', array['火鍋']::text[], null, 'https://www.threads.com/share/H6SYNtF0_', 'day_month', '{}'::text[], null, null),
  ('柒零生手做', '當日壽星免費 DIY 5 吋原味海綿蛋糕；當月壽星任選一份甜點製作 79 折', array['冰品甜點']::text[], null, 'https://www.threads.com/share/H6SYNtF0_', 'day_month', '{}'::text[], null, null),
  ('動手玩', '當日壽星甜點 7 折，當月壽星甜點 89 折', array['冰品甜點']::text[], null, 'https://www.threads.com/share/H6SYNtF0_', 'day_month', '{}'::text[], null, null),
  ('堤諾比薩', '當月壽星會員消費滿低消，贈綜合莓果甜星一份', array['披薩', '西式']::text[], '需加入會員', 'https://www.threads.com/share/H6SYNtF0_', 'month', '{}'::text[], null, null),
  ('我就厲害', '2 到 3 人與當月壽星同行整桌 95 折；4 人同行壽星 6 折；8 人同行壽星免費', '{}'::text[], null, 'https://www.threads.com/share/H6SYNtF0_', 'month', '{}'::text[], null, null),
  ('瓦崎燒烤', '當月壽星贈巨無霸海虎蝦一隻', array['燒烤/串燒']::text[], null, 'https://www.threads.com/share/H6SYNtF0_', 'month', '{}'::text[], null, null),
  ('赤富士日式燒肉鍋物', '當月壽星本人 85 折，打卡再送日本大扇貝或文甲花枝', array['燒烤/串燒', '火鍋', '日式']::text[], '加贈需打卡', 'https://www.threads.com/share/H6SYNtF0_', 'month', '{}'::text[], null, null),
  ('享享鍋物', '當月壽星會員：牛五花、鮮魚片、梅花豬、豆拼盤好禮四選一', array['火鍋']::text[], '需加入會員', 'https://www.threads.com/share/H6SYNtF0_', 'month', '{}'::text[], null, null),
  ('發肉燒肉', '當月壽星會員贈肉肉生日花，加升級一公升大生啤', array['燒烤/串燒']::text[], '需加入會員', 'https://www.threads.com/share/H6SYNtF0_', 'month', '{}'::text[], null, null),
  ('天母盛鑫', '當日壽星套餐 5 折，同行者享 9 折', array['西式']::text[], null, 'https://www.threads.com/share/H6SYNtF0_', 'day', '{}'::text[], null, null),
  ('武藏野森珈琲', '當日壽星消費贈特製鬆餅一份；當月壽星會員贈指定甜點一份', array['咖啡廳', '冰品甜點']::text[], '當月甜點需加入會員', 'https://www.threads.com/share/H6SYNtF0_', 'day_month', '{}'::text[], null, null),
  ('樂雅樂', '當月壽星出示 LINE 好友優惠券，享 88 折或 4 人同行 1 人免費', array['西式']::text[], '需加入 LINE 好友', 'https://www.threads.com/share/H6SYNtF0_', 'month', '{}'::text[], null, null),
  ('喫茶趣', '當月壽星會員綁定 APP，贈茶飲買一送一券', array['飲料']::text[], '需綁定 APP 會員', 'https://www.threads.com/share/H6SYNtF0_', 'month', '{}'::text[], null, null),
  ('唐吉訶德', '當月壽星會員贈優惠券，消費滿 500 元折 100 元', '{}'::text[], '需加入會員', 'https://www.threads.com/share/H6SYNtF0_', 'month', '{}'::text[], null, null),
  ('人从众', '四人同行，當月壽星排餐免費', array['牛排', '西式']::text[], null, 'https://www.threads.com/share/H6SYNtF0_', 'month', '{}'::text[], null, null),
  ('愛烤愛對囉', '四人同行當月壽星 7 折，八人同行當月壽星免費', array['燒烤/串燒']::text[], null, 'https://www.threads.com/share/H6SYNtF0_', 'month', '{}'::text[], null, null),
  ('老四川', '當月壽星可享遊戲轉盤一次機會', array['火鍋']::text[], null, 'https://www.threads.com/share/H6SYNtF0_', 'month', '{}'::text[], null, null),
  ('無老鍋', '當月壽星會員消費點數 2 倍，並贈無老菊花飲一壺或梅花豬一份', array['火鍋']::text[], '需加入會員', 'https://www.threads.com/share/H6SYNtF0_', 'month', '{}'::text[], null, null),
  ('銀櫃', '當月壽星歡唱費全免等優惠（各分店優惠不同）', array['娛樂']::text[], null, 'https://www.threads.com/share/H6SYNtF0_', 'month', '{}'::text[], null, null),
  ('超級巨星KTV', '當日壽星紅酒、蛋糕等好禮五選一，加餐飲券 600 元', array['娛樂']::text[], null, 'https://www.threads.com/share/H6SYNtF0_', 'day', '{}'::text[], null, null),
  ('小人國', '當月壽星贈 DIY 置物盒加 100 元餐飲券；當日壽星加贈合影券', array['娛樂']::text[], null, 'https://www.threads.com/share/H6SYNtF0_', 'day_month', array['桃園市']::text[], 'manual', now()),
  ('九族文化村', '線上預約，當月壽星享門票特價、頭目慶生會等優惠；當日壽星再加碼門票 500 元與驚喜禮物', array['娛樂']::text[], '需線上預約', 'https://www.threads.com/share/H6SYNtF0_', 'day_month', array['南投縣']::text[], 'manual', now()),
  ('義大遊樂世界', '當日壽星門票 199 元，當月壽星 666 元；當日、當月壽星都贈蛋糕兌換券', array['娛樂']::text[], null, 'https://www.threads.com/share/H6SYNtF0_', 'day_month', array['高雄市']::text[], 'manual', now()),
  ('哈拉影城', '當月壽星電影票買一送一', array['娛樂']::text[], null, 'https://www.threads.com/share/H6SYNtF0_', 'month', '{}'::text[], null, null),
  ('U2電影館', '當日會員壽星免費看一部電影；當月壽星享夥伴價團體票加贈 10 點', array['娛樂']::text[], '需加入會員', 'https://www.threads.com/share/H6SYNtF0_', 'day_month', '{}'::text[], null, null),
  ('錢櫃', '當月壽星會員贈美式炸點、500E 禮券、滿 12 人包廂升等', array['娛樂']::text[], '需加入會員', 'https://www.threads.com/share/H6SYNtF0_', 'month', '{}'::text[], null, null),
  ('好樂迪', '當月壽星會員平日買 3 小時送 3 小時，假日買 3 小時送 1 小時並贈精美好禮', array['娛樂']::text[], '需加入會員', 'https://www.threads.com/share/H6SYNtF0_', 'month', '{}'::text[], null, null),
  ('凱悅KTV', '當日壽星好禮四選一，當月壽星贈炸物四拼盤', array['娛樂']::text[], null, 'https://www.threads.com/share/H6SYNtF0_', 'day_month', '{}'::text[], null, null)
on conflict (brand) do nothing;
