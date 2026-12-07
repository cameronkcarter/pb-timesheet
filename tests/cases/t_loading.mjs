export default async ({ ok, sleep }) => {
  await sleep(300);
  ok(!document.body.hasAttribute("data-loading"), "page finishes loading");
};
