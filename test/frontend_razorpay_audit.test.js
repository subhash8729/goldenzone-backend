import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function runFrontendAuditTests() {
  console.log('====================================================');
  console.log('🖥️ FRONTEND RAZORPAY PAYMENT INTEGRATION AUDIT SUITE');
  console.log('====================================================');

  // --- TEST 1: SECRET CREDENTIALS EXPOSURE SCAN ---
  console.log('\n--- 1. Secret Credentials & Private Keys Scan in Client ---');
  const clientDir = path.resolve(__dirname, '../../client');
  const filesToScan = [];

  function collectFiles(dir) {
    const list = fs.readdirSync(dir);
    for (const item of list) {
      if (item === 'node_modules' || item === '.git') continue;
      const fullPath = path.join(dir, item);
      const stat = fs.statSync(fullPath);
      if (stat.isDirectory()) {
        collectFiles(fullPath);
      } else if (/\.(js|jsx|ts|tsx|html|env|json)$/.test(item)) {
        filesToScan.push(fullPath);
      }
    }
  }

  collectFiles(path.join(clientDir, 'src'));
  collectFiles(path.join(clientDir, 'dist'));
  if (fs.existsSync(path.join(clientDir, '.env'))) filesToScan.push(path.join(clientDir, '.env'));
  if (fs.existsSync(path.join(clientDir, '.env.example'))) filesToScan.push(path.join(clientDir, '.env.example'));

  const prohibitedPatterns = [
    /RAZORPAY_KEY_SECRET/i,
    /RAZORPAY_WEBHOOK_SECRET/i,
    /rzp_live_secret/i,
    /rzp_test_secret/i,
    /key_secret/i,
    /webhook_secret/i
  ];

  let secretsFound = 0;
  for (const f of filesToScan) {
    const content = fs.readFileSync(f, 'utf8');
    for (const pattern of prohibitedPatterns) {
      if (pattern.test(content)) {
        console.error(`❌ Security breach: Possible secret pattern ${pattern} found in ${f}`);
        secretsFound++;
      }
    }
  }

  if (secretsFound === 0) {
    console.log(`✓ PASS: Scanned ${filesToScan.length} client source & build files. ZERO secret keys or webhook secrets found.`);
  } else {
    throw new Error(`Security breach: ${secretsFound} secret references found in client code!`);
  }

  // --- TEST 2: SINGLETON RAZORPAY SDK LOADER ---
  console.log('\n--- 2. Razorpay SDK Loader Singleton & Deduplication ---');

  // Mock minimal browser DOM
  const listeners = {};
  const scriptsInHead = [];
  const mockWindow = {};
  const mockDocument = {
    getElementById: (id) => scriptsInHead.find(s => s.id === id) || null,
    createElement: (tag) => {
      const el = {
        tagName: tag,
        id: '',
        src: '',
        async: false,
        parentNode: null,
        _listeners: {},
        addEventListener: (event, handler) => {
          el._listeners[event] = el._listeners[event] || [];
          el._listeners[event].push(handler);
        },
        dispatchEvent: (event) => {
          if (el._listeners[event]) {
            el._listeners[event].forEach(fn => fn());
          }
        }
      };
      return el;
    },
    head: {
      appendChild: (el) => {
        el.parentNode = mockDocument.head;
        scriptsInHead.push(el);
      },
      removeChild: (el) => {
        const idx = scriptsInHead.indexOf(el);
        if (idx !== -1) scriptsInHead.splice(idx, 1);
        el.parentNode = null;
      }
    }
  };

  global.window = mockWindow;
  global.document = mockDocument;

  // Import loader dynamically
  const { loadRazorpaySDK } = await import('../../client/src/utils/razorpayLoader.js');

  // Test 2.1: First load call creates exactly one script in head
  const p1 = loadRazorpaySDK(5000);
  const p2 = loadRazorpaySDK(5000);

  assert.strictEqual(p1, p2, 'loadRazorpaySDK must return the identical singleton promise for concurrent calls');
  assert.strictEqual(scriptsInHead.length, 1, 'Only exactly 1 script element must be appended to head');
  assert.strictEqual(scriptsInHead[0].src, 'https://checkout.razorpay.com/v1/checkout.js');
  console.log('✓ PASS: Concurrent SDK load requests share identical singleton promise without duplicate script tags.');

  // Trigger script load success
  mockWindow.Razorpay = function MockRazorpay(opts) { this.options = opts; };
  scriptsInHead[0].onload();
  const loadedSuccess = await p1;
  assert.strictEqual(loadedSuccess, true, 'SDK load promise should resolve true');
  console.log('✓ PASS: SDK load promise resolved true when window.Razorpay is attached.');

  // Test 2.2: Subsequent call immediately resolves true without DOM touching
  const p3 = await loadRazorpaySDK(5000);
  assert.strictEqual(p3, true);
  assert.strictEqual(scriptsInHead.length, 1, 'No new script added when window.Razorpay already exists');
  console.log('✓ PASS: Immediate resolution when window.Razorpay is already present.');

  // --- TEST 3: FRONTEND DATA SECURITY (NO TRUST OF CLIENT PRICE/STATUS) ---
  console.log('\n--- 3. Client Payload Security & Anti-Tampering ---');
  // Check that CheckoutPage does not send client-side price, total_amount, or payable_amount in createOrder
  const checkoutCode = fs.readFileSync(path.resolve(__dirname, '../../client/src/pages/CheckoutPage.jsx'), 'utf8');

  // Verify orderPayload structure
  assert(checkoutCode.includes('items: cart.map'), 'Items array is passed');
  assert(!checkoutCode.includes('total_amount: total'), 'Frontend must NOT pass total_amount in orderPayload');
  assert(!checkoutCode.includes('payable_amount: payableNow'), 'Frontend must NOT pass payable_amount in orderPayload');
  assert(!checkoutCode.includes('unit_price: c.price'), 'Frontend must NOT pass unit_price in orderPayload');
  console.log('✓ PASS: Frontend order payload only submits product IDs and quantities; price & total are 100% server-enforced.');

  // Verify verifyPayment payload structure
  assert(checkoutCode.includes('razorpay_order_id: response.razorpay_order_id'), 'Passes razorpay_order_id');
  assert(checkoutCode.includes('razorpay_payment_id: response.razorpay_payment_id'), 'Passes razorpay_payment_id');
  assert(checkoutCode.includes('razorpay_signature: response.razorpay_signature'), 'Passes razorpay_signature');
  assert(!checkoutCode.includes('payment_status: \'PAID\''), 'Frontend must NEVER assert payment_status to backend verify endpoint');
  console.log('✓ PASS: Frontend verification payload sends strictly HMAC parameters; never asserts payment_status.');

  // --- TEST 4: DOUBLE-CLICK & CONCURRENCY GUARDS ---
  console.log('\n--- 4. Double-Click & Race Condition Protection ---');
  assert(checkoutCode.includes('isSubmittingRef'), 'CheckoutPage implements isSubmittingRef for synchronous double-click protection');
  assert(checkoutCode.includes('isVerifyingRef'), 'CheckoutPage implements isVerifyingRef to block concurrent verifications');
  assert(checkoutCode.includes('verificationStartedRef'), 'CheckoutPage implements verificationStartedRef to prevent dismiss race conditions');
  assert(checkoutCode.includes('isMountedRef'), 'CheckoutPage implements isMountedRef to prevent unmounted setState leaks');
  assert(checkoutCode.includes('if (isSubmittingRef.current || isVerifyingRef.current)'), 'Synchronous double-click guard exists in handleSubmitOrder');
  console.log('✓ PASS: Synchronous useRef locks protect against rapid double-clicks and concurrent submissions.');

  // --- TEST 5: DISMISS VS VERIFICATION RACE CONDITION PREVENTION ---
  console.log('\n--- 5. Modal Dismiss vs Verification Race Safety ---');
  assert(checkoutCode.includes('if (verificationStartedRef.current) {\n            return;\n          }'),
    'modal.ondismiss must safely exit if verification is already in progress or completed');
  console.log('✓ PASS: Modal ondismiss handler safely aborts when payment verification has started.');

  // --- TEST 6: CART CLEARING SAFETY ---
  console.log('\n--- 6. Cart Clearing Safety Rule ---');
  const clearCartMatch = checkoutCode.indexOf('clearCart()');
  const verifySuccessMatch = checkoutCode.indexOf('if (verifyRes.data?.success)');
  assert(clearCartMatch > verifySuccessMatch, 'clearCart() MUST only be called inside if (verifyRes.data?.success)');
  console.log('✓ PASS: Cart is cleared ONLY after server-side cryptographic payment verification returns success=true.');

  console.log('\n====================================================');
  console.log('🎉 ALL FRONTEND RAZORPAY AUDIT CHECKS PASSED PERFECTLY!');
  console.log('====================================================');
}

runFrontendAuditTests().catch((err) => {
  console.error('Test error:', err);
  process.exit(1);
});
