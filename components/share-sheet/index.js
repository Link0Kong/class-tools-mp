'use strict';
Component({
  properties: {
    show: { type: Boolean, value: false },
    sheetTitle: { type: String, value: '分享' },
    preview: { type: String, value: '' },
    fallback: { type: String, value: '' },
    previewAlt: { type: String, value: '' },
    titleText: { type: String, value: '' },
    hasPoster: Boolean,
    posterPending: Boolean,
    cardPending: Boolean,
    cardBlocked: Boolean,
    cardPendingRoute: Boolean,
    cardError: String,
    imageLabel: { type: String, value: '发送图片' },
    cardLabel: { type: String, value: '分享小程序卡片' },
  },
  data: {
    previewMode: 'image',
    cardPreview: ''
  },
  observers: {
    'preview, fallback, cardPending': function (preview, fallback, pending) {
      this.setData({ cardPreview: preview || (pending ? '' : fallback) });
    },
    show: function (show) {
      if (!show) return;
      this.setData({ previewMode: 'image' });
    }
  },
  methods: {
    onClose() { this.triggerEvent('close'); },
    pickMode(e) {
      const m = String((e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.m) || 'card');
      this.setData({ previewMode: m === 'image' ? 'image' : 'card' });
    },
    onSave() { this.triggerEvent('save'); },
    onRetry() { this.triggerEvent('retry'); },
    zoom() {
      const path = this.data.previewMode === 'card' || !this.data.hasPoster ? this.data.cardPreview : this.data.previewAlt;
      if (path) wx.previewImage({ current: path, urls: [path] });
    },
    onImage() {
      if (this.data.posterPending) return;
      this.triggerEvent('image');
    }
  }
});
