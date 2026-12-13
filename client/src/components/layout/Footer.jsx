export default function Footer() {
  return (
    <footer className="site-footer">
      <div className="container footer-inner">
        <p className="footer-scope">
          <strong>ProofChain</strong> is a web application with account registration, secure
          cookie-based sessions, and protected user and administrator areas.
        </p>
        <p className="footer-scope">
          Built with React, Vite, Express and MongoDB. Shipment histories are hash-chained with
          SHA-256 and can be verified without an account.
        </p>
      </div>
    </footer>
  );
}
