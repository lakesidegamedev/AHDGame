export function sbaCreditUrl(id: string) {
  return "/corporation/" + encodeURIComponent(id) + "?tab=finance&sub=credit#sba-credit";
}
export function sbaBankUrl(id: string) {
  return "/banking?sba=" + encodeURIComponent(id);
}
