import { ShieldCheck } from 'lucide-react';

export default function Footer() {
  return (
    <footer className="site-footer">
      <div className="container footer-inner">
        <ShieldCheck aria-hidden="true" />
        <p className="footer-scope">
          <strong>ProofChain</strong> — tamper-evident shipment delivery ledger with SHA-256
          hash chaining and HMAC-signed audit receipts.
        </p>
      </div>
    </footer>
  );
}
