// 店家品項照片。店名裡有 shop 的店家，品名對得到就顯示 photos/ 裡的照片，對不到就用 emoji。
// 要加別家店：把照片放進 photos/新資料夾/，在下面多加一組。
export const PHOTO_SETS = [
  {
    shop: '華得來', // 照片來源：華得來雲端點餐（沙鹿店），2026-12-17
    dir: 'photos/wal/',
    items: {
      '烏龍': '01.jpg',
      '青茶': '02.jpg',
      '綠茶': '03.jpg',
      '紅茶': '04.jpg',
      '梅子綠茶': '05.jpg',
      '蜂蜜綠茶': '06.jpg',
      '養樂多綠': '07.jpg',
      '冰淇淋紅茶': '08.jpg',
      '鮮奶茶': '09.jpg',
      '芝麻珍珠鮮奶茶': '10.jpg',
      '原味珍珠鮮奶茶': '11.jpg',
      '混珍珠鮮奶茶': '12.jpg',
      '紅豆鮮奶茶': '13.jpg',
      '仙草凍鮮奶茶': '14.jpg',
      '檸檬汁': '15.jpg',
      '翡翠檸檬': '16.jpg',
      '葡萄柚綠茶': '17.jpg',
      '蘋果綠茶': '18.jpg',
      '芋頭鮮奶': '19.jpg',
      '黑糖珍珠鮮奶': '20.jpg',
      '奶茶': '21.jpg',
      '芝麻珍奶': '22.jpg',
      '原味珍奶': '23.jpg',
      '混珍珠奶茶': '24.jpg',
      '紅豆奶茶': '25.jpg',
      '仙草凍奶茶': '26.jpg',
      '薑母茶': '27.jpg',
      '燒仙草': '28.jpg',
      '薑母奶茶': '29.jpg',
      '薑母鮮奶茶': '30.jpg',
    },
  },
];

/** 回傳這家店這個品項的照片網址；沒有就回傳 null。 */
export function photoFor(shopName, itemName) {
  if (!shopName || !itemName) return null;
  const set = PHOTO_SETS.find((p) => shopName.includes(p.shop));
  const file = set?.items[itemName.trim()];
  return file ? set.dir + file : null;
}
