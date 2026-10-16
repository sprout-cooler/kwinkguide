package main

// 天气组件服务端：代理公开免钥天气 API（wttr.in）+ 内存缓存 30 分钟。
// 前端只读聚合结果，不直连外网；抓取失败保留旧缓存（stale 可用）。

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
)

type weatherCacheEntry struct {
	data      gin.H
	fetched   time.Time
	err       string
}

var (
	weatherMu    sync.Mutex
	weatherCache = map[string]weatherCacheEntry{}
)

// handleWeather GET /api/weather?city=北京（需 Bearer；网关/设备双引擎共用）。
// 返回精简结构：{city, temp, text, humidity, wind, forecast:[{date,max,min,text}]}
func handleWeather(store *Store) gin.HandlerFunc {
	return func(c *gin.Context) {
		city := strings.TrimSpace(c.Query("city"))
		if city == "" {
			city = "北京"
		}
		if len([]rune(city)) > 30 {
			c.JSON(http.StatusBadRequest, gin.H{"error": "city too long"})
			return
		}
		weatherMu.Lock()
		defer weatherMu.Unlock()
		ent, cached := weatherCache[city]
		if !cached || time.Since(ent.fetched) > 30*time.Minute {
			data, err := fetchWeather(city)
			if err == nil {
				ent = weatherCacheEntry{data: data, fetched: time.Now()}
			} else if cached && ent.data != nil {
				ent.err = err.Error()
				ent.fetched = time.Now()
			} else {
				ent = weatherCacheEntry{fetched: time.Now(), err: err.Error()}
			}
			weatherCache[city] = ent
		}
		if ent.data == nil {
			c.JSON(http.StatusBadGateway, gin.H{"error": "天气源不可用: " + ent.err, "city": city})
			return
		}
		out := gin.H{"city": city, "fetched_at": ent.fetched.Format(time.RFC3339), "stale": time.Since(ent.fetched) > 35*time.Minute}
		for k, v := range ent.data {
			out[k] = v
		}
		c.JSON(http.StatusOK, out)
	}
}

func fetchWeather(city string) (gin.H, error) {
	u := "https://wttr.in/" + url.PathEscape(city) + "?format=j1"
	client := &http.Client{Timeout: 10 * time.Second}
	req, err := http.NewRequest("GET", u, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (compatible; KwinkGuide/0.5)")
	req.Header.Set("Accept-Language", "zh-CN,zh;q=0.9")
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	if err != nil {
		return nil, err
	}
	var raw struct {
		CurrentCondition []struct {
			TempC       string `json:"temp_C"`
			Humidity    string `json:"humidity"`
			WindspeedKmph string `json:"windspeedKmph"`
			LangZh      []struct {
				Value string `json:"value"`
			} `json:"lang_zh"`
			WeatherDesc []struct {
				Value string `json:"value"`
			} `json:"weatherDesc"`
		} `json:"current_condition"`
		Weather []struct {
			Date     string `json:"date"`
			MaxTempC string `json:"maxtempC"`
			MinTempC string `json:"mintempC"`
			Hourly   []struct {
				WeatherDesc []struct {
					Value string `json:"value"`
				} `json:"weatherDesc"`
			} `json:"hourly"`
		} `json:"weather"`
	}
	if err := json.Unmarshal(body, &raw); err != nil {
		return nil, fmt.Errorf("解析失败: %w", err)
	}
	if len(raw.CurrentCondition) == 0 {
		return nil, fmt.Errorf("无当前天气数据")
	}
	cur := raw.CurrentCondition[0]
	text := ""
	if len(cur.LangZh) > 0 {
		text = cur.LangZh[0].Value
	} else if len(cur.WeatherDesc) > 0 {
		text = cur.WeatherDesc[0].Value
	}
	forecast := make([]gin.H, 0, 3)
	for i, w := range raw.Weather {
		if i >= 3 {
			break
		}
		desc := ""
		if len(w.Hourly) > 0 && len(w.Hourly[0].WeatherDesc) > 0 {
			desc = w.Hourly[0].WeatherDesc[0].Value
		}
		forecast = append(forecast, gin.H{
			"date": w.Date,
			"max":  w.MaxTempC,
			"min":  w.MinTempC,
			"text": desc,
		})
	}
	return gin.H{
		"temp":     cur.TempC,
		"text":     text,
		"humidity": cur.Humidity,
		"wind":     cur.WindspeedKmph,
		"forecast": forecast,
	}, nil
}
