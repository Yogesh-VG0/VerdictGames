// Runs inside the page via Playwright. A preview, a link and a title-only
// placeholder each represent one card, regardless of how many anchors it has.
export function captureCards(root) {
  return [...root.querySelectorAll('[data-catalogue-card]')].map(card=>{
    const link=card.querySelector('a[href^="/game/"]');
    const frame=card.querySelector('[data-card-art]');
    const failed=frame?.querySelector('.poster-placeholder');
    return {
      slug:link?.getAttribute('href')?.slice(6).split('?')[0] || card.dataset.catalogueCard,
      title:card.querySelector('h3,h4')?.textContent?.trim() || card.dataset.catalogueCard,
      released:card.dataset.release,
      preview:!link,
      art:failed?'missing':frame?.querySelector('[data-wide-art]')?'wide':frame?.dataset.cardArt || 'missing'
    };
  });
}
