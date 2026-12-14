CXX ?= g++
CC ?= gcc
CXXFLAGS ?= -std=c++11 -O2 -g -Wall -Wextra -Wno-unused-parameter -Iinclude -Isrc
CFLAGS ?= -O2 -g -Iinclude

# Portable host-test sources come from test/portable_sources.txt, the single
# list shared with run_tests.ps1 (see the header there for why ESP32-only
# src/*.cpp files are excluded; PlatformIO still builds all of src/).
ifeq (,$(wildcard test/portable_sources.txt))
$(error test/portable_sources.txt not found -- host-test source list is required)
endif
CORE_SRC := $(shell tr -d '\r' < test/portable_sources.txt | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$$//' -e '/^#/d' -e '/^$$/d')

OBJS = $(CORE_SRC:.cpp=.o) unishox2.o

.PHONY: all test clean

all: test_core

test_core: test/test_core.cpp $(OBJS)
	$(CXX) $(CXXFLAGS) $^ -o $@

unishox2.o: src/unishox2.c
	$(CC) $(CFLAGS) -c $< -o $@

%.o: %.cpp
	$(CXX) $(CXXFLAGS) -c $< -o $@

test: test_core
	./test_core

clean:
	rm -f $(OBJS) test_core vector
