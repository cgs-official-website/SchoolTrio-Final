// src/services/whatsappService.js

/**
 * Service to interact with the secure WhatsApp backend API.
 * Never stores or transmits the actual WhatsApp Access Token from the client.
 */

import { apiClient } from '../api/client';

const API_ENDPOINT = '/api/v1/whatsapp-service';

function extractErrorMessage(error, fallback) {
  if (!error) return fallback;
  if (typeof error === 'string') return error;
  return error.message || error?.details?.message || fallback;
}

export const whatsappService = {
  /**
   * Tests the Meta WhatsApp Cloud API connection using the provided credentials.
   * Only used in the API Integrations page.
   */
  async testConnection(schoolId, credentials) {
    try {
      return await apiClient(API_ENDPOINT, {
        method: 'POST',
        body: {
          action: 'test',
          schoolId,
          credentials
        }
      });
    } catch (error) {
      console.error('WhatsApp Test Connection Error:', error);
      throw new Error(extractErrorMessage(error, 'Connection failed'));
    }
  },

  /**
   * Sends a PTM notification to the parent of the specified student.
   * Failures here should be caught gracefully so as not to break the main application flow.
   */
  async sendPTMNotification(schoolId, ptmId, ptmData) {
    try {
      return await apiClient(API_ENDPOINT, {
        method: 'POST',
        body: {
          action: 'sendPTM',
          schoolId,
          ptmId,
          studentId: ptmData.studentId,
          ptmData
        }
      });
    } catch (error) {
      console.error('WhatsApp sendPTMNotification Error:', error);
      return { success: false, error: extractErrorMessage(error, 'Failed to send PTM notification') };
    }
  },

  /**
   * Sends a Noticeboard notification to the targeted audience.
   */
  async sendNoticeNotification(schoolId, noticeId, noticeData) {
    try {
      return await apiClient(API_ENDPOINT, {
        method: 'POST',
        body: {
          action: 'sendNotice',
          schoolId,
          noticeId,
          noticeData
        }
      });
    } catch (error) {
      console.error('WhatsApp sendNoticeNotification Error:', error);
      return { success: false, error: extractErrorMessage(error, 'Failed to send Notice notification') };
    }
  }
};
