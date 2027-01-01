/** Stands for cards that aren't drawn. The browser mustn't hold on to it to keep the page still: the cards are what stays put. */
export default function Space({ height }: { height: number }) {
  return height > 0 ? <div aria-hidden="true" data-space style={{ height, overflowAnchor: 'none' }} /> : null;
}
