// The game has no use for WebRTC, the one way a page in Android's WebView can open a connection
// that the WebView's blocked network loads and the Content Security Policy do not cover. The APK
// from GitHub holds the Internet permission for Check for updates, so this classic script removes
// the peer connection API before any other script runs. It narrows what code in the page can do
// but is not a sandbox: a new frame would bring its own copy.
for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel', 'RTCSessionDescription',
  'RTCIceCandidate', 'RTCRtpSender', 'RTCRtpReceiver', 'RTCRtpTransceiver']) {
  try { delete window[name]; } catch { /* Already gone. */ }
}
