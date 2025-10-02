import { Client } from '@stomp/stompjs';
import SockJS from 'sockjs-client';
import { API_ENDPOINTS } from '../utils/apiConfig';
import { 
  addRealTimeNotification, 
  setConnectionStatus, 
  updateNotificationCounts,
  // ❌ REMOVE fetchNotificationCounts import - we'll rely on optimistic updates
} from '../redux/notificationSlice';

class NotificationWebSocketService {
  constructor() {
    this.client = null;
    this.dispatch = null;
    this.userId = null;
    this.reconnectAttempts = 0;
    this.maxReconnectAttempts = 5;
    this.reconnectInterval = 5000; // 5 seconds
    this.isConnecting = false;
    this.subscriptions = new Map();
  }

  // Initialize the WebSocket connection
  connect(userId, token, dispatch) {
    if (this.isConnecting || (this.client && this.client.connected)) {
      console.log('NotificationWS: Already connected or connecting');
      return;
    }

    this.dispatch = dispatch;
    this.userId = userId;
    this.isConnecting = true;

    try {
      // Create STOMP client with SockJS
      const baseWsUrl = API_ENDPOINTS.BASE.replace('/api', '/ws/notifications');
      const wsUrl = `${baseWsUrl}?token=Bearer_${token}`;
      
      console.log('NotificationWS: Connecting to:', `${baseWsUrl}?token=Bearer_${token.substring(0, 20)}...`);
      
      this.client = new Client({
        webSocketFactory: () => {
          const sockjs = new SockJS(wsUrl, null, {
            transports: ['websocket', 'xhr-streaming', 'xhr-polling']
          });
          return sockjs;
        },
        
        connectHeaders: {
          Authorization: `Bearer ${token}`,
        },
        
        reconnectDelay: this.reconnectInterval,
        heartbeatIncoming: 4000,
        heartbeatOutgoing: 4000,

        onConnect: (frame) => {
          console.log('NotificationWS: Connected successfully');
          this.isConnecting = false;
          this.reconnectAttempts = 0;
          
          if (this.dispatch) {
            this.dispatch(setConnectionStatus(true));
            
            // ✅ REMOVED: Don't fetch counts on connect
            // The NotificationsScreen already fetches them on mount
            // this.dispatch(fetchNotificationCounts()); 
          }
          
          // Subscribe to user-specific notifications
          this.subscribeToNotifications();
        },

        onStompError: (frame) => {
          console.error('NotificationWS: STOMP error', frame);
          this.isConnecting = false;
          
          if (this.dispatch) {
            this.dispatch(setConnectionStatus(false));
          }
          
          this.handleReconnection();
        },

        onWebSocketError: (error) => {
          console.error('NotificationWS: WebSocket error', error);
          this.isConnecting = false;
          
          if (this.dispatch) {
            this.dispatch(setConnectionStatus(false));
          }
        },

        onWebSocketClose: (event) => {
          console.log('NotificationWS: Connection closed');
        },

        onDisconnect: () => {
          console.log('NotificationWS: Disconnected');
          this.isConnecting = false;
          
          if (this.dispatch) {
            this.dispatch(setConnectionStatus(false));
          }
          
          this.handleReconnection();
        },
      });

      // Activate the connection
      this.client.activate();
      
    } catch (error) {
      console.error('NotificationWS: Connection error', error);
      this.isConnecting = false;
      
      if (this.dispatch) {
        this.dispatch(setConnectionStatus(false));
      }
      
      this.handleReconnection();
    }
  }

  // Subscribe to notification topics
  subscribeToNotifications() {
    if (!this.client || !this.client.connected || !this.userId) {
      console.log('NotificationWS: Cannot subscribe - not ready');
      return;
    }

    try {
      // Subscribe to user-specific notifications
      const userTopic = `/topic/notifications/${this.userId}`;
      console.log('NotificationWS: Subscribing to', userTopic);
      
      const subscription = this.client.subscribe(userTopic, (message) => {
        try {
          const notification = JSON.parse(message.body);
          console.log('NotificationWS: Received new notification:', notification);
          
          if (this.dispatch) {
            // Add the notification to Redux store
            // This will automatically update counts via the reducer
            this.dispatch(addRealTimeNotification(notification));
            
            // ✅ REMOVED: Don't fetch counts here
            // The reducer already updates counts when adding a notification
            // this.dispatch(fetchNotificationCounts());
            
            // Show system notification if app is in background
            this.showSystemNotification(notification);
          }
        } catch (error) {
          console.error('NotificationWS: Error processing notification', error);
        }
      });

      this.subscriptions.set('notifications', subscription);

      // Subscribe to notification count updates
      // This handles server-side count updates (like when marking read on another device)
      const countTopic = `/topic/notifications/${this.userId}/counts`;
      console.log('NotificationWS: Subscribing to', countTopic);
      
      const countSubscription = this.client.subscribe(countTopic, (message) => {
        try {
          const counts = JSON.parse(message.body);
          console.log('NotificationWS: Received count update:', counts);
          
          if (this.dispatch) {
            // ✅ This is OK - it's a real-time update from the server
            // But make sure your backend only sends this when counts actually change
            this.dispatch(updateNotificationCounts(counts));
          }
        } catch (error) {
          console.error('NotificationWS: Error processing count update', error);
        }
      });

      this.subscriptions.set('counts', countSubscription);
      
      console.log('NotificationWS: All subscriptions completed');
      
    } catch (error) {
      console.error('NotificationWS: Subscription error', error);
    }
  }

  // Show system notification (for background notifications)
  showSystemNotification(notification) {
    // This would integrate with expo-notifications for push notifications
    // Implementation for system notifications would go here
  }

  // Handle reconnection logic
  handleReconnection() {
    if (this.reconnectAttempts >= this.maxReconnectAttempts) {
      console.log('NotificationWS: Max reconnection attempts reached');
      return;
    }

    this.reconnectAttempts++;
    console.log(`NotificationWS: Reconnection attempt ${this.reconnectAttempts}/${this.maxReconnectAttempts}`);
    
    setTimeout(() => {
      if (this.userId && this.dispatch) {
        if (this.client && !this.client.connected) {
          this.client.activate();
        }
      }
    }, this.reconnectInterval * this.reconnectAttempts);
  }

  // Disconnect from WebSocket
  disconnect() {
    console.log('NotificationWS: Disconnecting...');
    
    // Unsubscribe from all topics
    this.subscriptions.forEach((subscription, topic) => {
      try {
        subscription.unsubscribe();
      } catch (error) {
        console.error('NotificationWS: Error unsubscribing from', topic, error);
      }
    });
    
    this.subscriptions.clear();
    
    // Deactivate the client
    if (this.client) {
      this.client.deactivate();
      this.client = null;
    }
    
    // Reset state
    this.userId = null;
    this.dispatch = null;
    this.reconnectAttempts = 0;
    this.isConnecting = false;
    
    console.log('NotificationWS: Disconnected');
  }

  // Check connection status
  isConnected() {
    return this.client && this.client.connected;
  }

  // Send a message (for future use)
  sendMessage(destination, message) {
    if (this.client && this.client.connected) {
      this.client.publish({
        destination,
        body: JSON.stringify(message),
      });
    }
  }

  // Mark notification as seen via WebSocket
  markNotificationAsSeen(notificationId) {
    this.sendMessage('/app/notifications/mark-seen', {
      notificationId,
      userId: this.userId,
    });
  }

  // Get connection info
  getConnectionInfo() {
    return {
      connected: this.isConnected(),
      userId: this.userId,
      reconnectAttempts: this.reconnectAttempts,
      subscriptions: Array.from(this.subscriptions.keys()),
    };
  }
}

// Create singleton instance
const notificationWebSocketService = new NotificationWebSocketService();

export default notificationWebSocketService;