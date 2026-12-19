function escapeXml(text) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function Watermark({ text }) {
  const svg =
    "<svg xmlns='http://www.w3.org/2000/svg' width='340' height='190'>" +
    "<text x='170' y='95' text-anchor='middle' dominant-baseline='middle' " +
    "font-family='Arial, sans-serif' font-size='15' fill='black' " +
    "transform='rotate(-25 170 95)'>" +
    escapeXml(text) +
    '</text></svg>'

  const image = `url("data:image/svg+xml,${encodeURIComponent(svg)}")`

  return <div className="watermark" style={{ backgroundImage: image }} aria-hidden="true" />
}

export default Watermark