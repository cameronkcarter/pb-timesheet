export default async ({ $, ok, document }) => { ok(document.body.textContent.length > 100, "page rendered"); };
